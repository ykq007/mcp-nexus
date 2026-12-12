import type { WorkerContext } from '../context.js';
import { D1Client, generateId } from '../db/d1.js';
import { checkMcpLimits } from '../rateLimit/check.js';
import { getSettings } from '../services/settings.js';
import { buildQueryMetadata, parseUsageLogMode, shouldLogUsage } from '../utils/usageLog.js';
import { isObject, isNonBlank } from '../utils/validation.js';
import { executeTool } from './executeTool.js';
import { listTools, parseToolCall, type ToolCall } from './tools.js';

const jsonrpc = '2.0';
type RequestId = string | number | null | undefined;

export async function handleMcpRequest(c: WorkerContext): Promise<Response> {
  let body: unknown;
  try {
    body = await c.req.json<unknown>();
  } catch {
    return c.json({ jsonrpc, id: null, error: { code: -32700, message: 'Parse error' } }, 400);
  }
  if (!isObject(body) || body.jsonrpc !== jsonrpc || !isNonBlank(body.method)
      || (body.id != null && typeof body.id !== 'string' && typeof body.id !== 'number')) {
    return c.json({ jsonrpc, id: null, error: { code: -32600, message: 'Invalid request' } }, 400);
  }

  const { id } = body;
  const tokenId = c.get('clientTokenId');
  if (!tokenId) return c.json({ jsonrpc, id, error: { code: -32600, message: 'Authorization required' } }, 401);
  try {
    const limit = await checkMcpLimits(c.env, tokenId, c.get('clientTokenRateLimit'));
    if (limit) {
      return c.json({ jsonrpc, id, error: { code: -32029, message: 'Rate limit exceeded', data: limit } }, 429);
    }

    const db = new D1Client(c.env.DB);
    switch (body.method) {
      case 'initialize':
        return c.json({ jsonrpc, id, result: {
          protocolVersion: '2024-11-05',
          serverInfo: { name: 'mcp-nexus', version: '1.0.0' },
          capabilities: { tools: {} },
        } });
      case 'tools/list': {
        const { researchEnabled } = await getSettings(db, c.env);
        return c.json({ jsonrpc, id, result: { tools: listTools(c.get('clientTokenAllowedTools'), researchEnabled) } });
      }
      case 'tools/call':
        return await handleToolCall(c, db, tokenId, body.params, id);
      default:
        return c.json({ jsonrpc, id, error: { code: -32601, message: `Method not found: ${body.method}` } });
    }
  } catch {
    return c.json({ jsonrpc, id, error: { code: -32603, message: 'Internal error' } }, 500);
  }
}

async function handleToolCall(c: WorkerContext, db: D1Client, tokenId: string, params: unknown, id: RequestId) {
  const call = parseToolCall(params, c.get('clientTokenAllowedTools'));
  if ('code' in call) return c.json({ jsonrpc, id, error: call });

  const start = Date.now();
  const settings = await getSettings(db, c.env);
  const result = await executeTool({
    db, settings, secret: c.env.KEY_ENCRYPTION_SECRET, signal: c.req.raw.signal,
  }, call);
  const message = result.isError ? result.content[0].text : null;
  c.executionCtx.waitUntil(recordUsage(c, db, tokenId, call, Date.now() - start, message)
    .catch(() => console.error('Usage log write failed')));
  return c.json({ jsonrpc, id, result });
}

async function recordUsage(
  c: WorkerContext,
  db: D1Client,
  clientTokenId: string,
  { provider, name, args }: ToolCall,
  latencyMs: number,
  errorMessage: string | null,
) {
  const isTavily = provider === 'tavily';
  const mode = parseUsageLogMode(isTavily ? c.env.TAVILY_USAGE_LOG_MODE : c.env.BRAVE_USAGE_LOG_MODE);
  if (!shouldLogUsage(mode)) return;
  const secret = isTavily ? c.env.TAVILY_USAGE_HASH_SECRET : c.env.BRAVE_USAGE_HASH_SECRET;
  const query = [args.query, args.input, args.url].find(isNonBlank);
  const metadata = await buildQueryMetadata(query, mode, secret);
  await db.insertUsageLog(provider, {
    id: generateId(),
    timestamp: new Date().toISOString(),
    toolName: name,
    outcome: errorMessage === null ? 'success' : 'error',
    latencyMs,
    clientTokenId,
    clientTokenPrefix: c.get('clientTokenPrefix') ?? null,
    upstreamKeyId: null,
    queryHash: metadata.queryHash ?? null,
    queryPreview: metadata.queryPreview ?? null,
    argsJson: JSON.stringify(Object.keys(args).filter(key => args[key] !== undefined)),
    errorMessage,
  });
}
