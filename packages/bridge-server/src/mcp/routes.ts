import type { Express, Request, Response } from 'express';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import { validateClientToken, type PrismaClient } from '@mcp-nexus/db';
import {
  createCombinedProxyServer,
  getDefaultParametersFromEnv,
  parseDefaultParametersJson,
  type BraveOverflowMode,
  type BraveClient,
  type TavilyClient
} from '@mcp-nexus/core';

import { requestContext } from '../context.js';
import { asyncHandler } from '../asyncHandler.js';
import { storedTools } from '../auth/tokenSettings.js';
import { configuredLimit, FixedWindowRateLimiter } from '../auth/rateLimit.js';
import type { ServerSettings } from '../settings/serverSettings.js';
import type { TavilyKeyPool } from '../tavily/keyPool.js';
import type { SessionRegistry } from './sessionTransport.js';

type McpDependencies = {
  prisma: PrismaClient;
  sessions: SessionRegistry;
  pool: TavilyKeyPool;
  tavilyClient: TavilyClient;
  braveClient: BraveClient;
  braveOverflow: BraveOverflowMode;
  braveMaxQueueMs: number;
  serverSettings: ServerSettings;
};

function readToken(req: Request): string | undefined {
  const header = req.get('authorization');
  if (header !== undefined) return /^Bearer ([^\s]+)$/i.exec(header)?.[1];
  if (process.env.ENABLE_QUERY_AUTH !== 'true') return;
  const token = req.query.tavilyApiKey ?? req.query.token;
  return typeof token === 'string' ? token : undefined;
}

function rejectSession(res: Response, post: boolean): void {
  if (!post) {
    res.status(400).send('Invalid or missing session ID');
    return;
  }
  res.status(400).json({
    jsonrpc: '2.0',
    error: { code: -32000, message: 'Bad Request: No valid session ID provided' },
    id: null
  });
}

export function registerMcpRoutes(app: Express, deps: McpDependencies): void {
  const { prisma, sessions, pool, tavilyClient, braveClient, braveOverflow, braveMaxQueueMs, serverSettings } = deps;
  const global = new FixedWindowRateLimiter({
    maxPerWindow: configuredLimit(process.env.MCP_GLOBAL_RATE_LIMIT_PER_MINUTE, 600), windowMs: 60_000
  });
  const perToken = new FixedWindowRateLimiter({
    maxPerWindow: configuredLimit(process.env.MCP_RATE_LIMIT_PER_MINUTE, 60), windowMs: 60_000
  });
  const checkCredits = process.env.ENABLE_TAVILY_CREDITS_CHECK !== 'false';

  const handle = asyncHandler(async (req, res) => {
    const post = req.method === 'POST';
    const rawToken = readToken(req);
    const auth = rawToken ? await validateClientToken(prisma, rawToken) : undefined;
    if (!rawToken || !auth?.ok) {
      const error = auth && !auth.ok ? auth.error : 'Missing Authorization: Bearer <token>';
      if (post) res.status(401).json({ error });
      else res.status(401).send(error);
      return;
    }

    const { clientTokenId, prefix, rateLimit } = auth;
    const allowedTools = storedTools(auth.allowedTools);
    const sessionId = req.get('mcp-session-id');
    const existing = sessionId && sessions.get(sessionId, clientTokenId);
    if (!existing && !(post && !sessionId && isInitializeRequest(req.body))) {
      return rejectSession(res, post);
    }

    if (post) {
      const now = Date.now();
      const total = global.check('global', now);
      const check = total.ok ? perToken.check(clientTokenId, now, rateLimit ?? undefined) : total;
      if (!check.ok) {
        res.setHeader('Retry-After', String(Math.ceil(check.retryAfterMs / 1000)));
        res.status(429).json({ error: 'Rate limit exceeded', retryAfterMs: check.retryAfterMs });
        return;
      }
      if (checkCredits && hasTavilyToolsCallRequest(req.body, allowedTools)) {
        const credits = await pool.preflightCreditsCheck();
        if (!credits.ok) {
          const { status, error, retryAfterMs } = credits;
          if (typeof retryAfterMs === 'number' && Number.isFinite(retryAfterMs)) {
            res.setHeader('Retry-After', String(Math.max(1, Math.ceil(retryAfterMs / 1000))));
          }
          res.status(status).json({ error, retryAfterMs });
          return;
        }
      }
    }

    const authInfo: AuthInfo = {
      token: rawToken, clientId: clientTokenId, scopes: [], extra: { tokenPrefix: prefix }
    };
    Object.assign(req, { auth: authInfo });
    await requestContext.run({ clientTokenId, clientTokenPrefix: prefix, allowedTools }, async () => {
      if (existing) {
        await existing.handleRequest(req, res, post ? req.body : undefined);
        return;
      }
      const defaultParametersHeader = req.get('default_parameters');
      const server = createCombinedProxyServer({
        serverName: 'tavily-mcp',
        serverVersion: '0.2.16',
        tavilyClient, braveClient, braveOverflow, braveMaxQueueMs,
        getDefaultParameters: () => ({
          ...getDefaultParametersFromEnv(), ...parseDefaultParametersJson(defaultParametersHeader)
        }),
        getSearchSourceMode: () => serverSettings.getSearchSourceMode(),
        getResearchEnabled: () => serverSettings.getResearchEnabled(),
        getAllowedTools: () => {
          const current = requestContext.getStore();
          return current ? current.allowedTools : [];
        }
      });
      const transport = sessions.create(clientTokenId);
      try {
        await server.connect(transport);
        await transport.handleRequest(req, res, req.body);
      } catch (error) {
        await transport.close().catch(() => {});
        throw error;
      }
      if (!transport.sessionId || res.statusCode >= 400) await transport.close();
    });
  });

  app.post('/mcp', handle);
  app.get('/mcp', handle);
  app.delete('/mcp', handle);
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function hasTavilyToolsCallRequest(body: unknown, allowedTools: string[] | null = null): boolean {
  if (!body) return false;
  if (Array.isArray(body)) return body.some(item => hasTavilyToolsCallRequest(item, allowedTools));
  if (!isObjectRecord(body) || body.method !== 'tools/call') return false;

  const params = isObjectRecord(body.params) ? body.params : undefined;
  const toolName = params?.name;
  return typeof toolName === 'string' && toolName.startsWith('tavily_') && (!allowedTools || allowedTools.includes(toolName));
}
