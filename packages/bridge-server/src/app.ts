import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

import { createMcpExpressApp } from '@modelcontextprotocol/sdk/server/express.js';
import express from 'express';

import { PrismaClient } from '@mcp-nexus/db';
import {
  parseTavilyKeySelectionStrategy,
  parseSearchSourceMode,
  type BraveOverflowMode
} from '@mcp-nexus/core';

import { tryParseAes256GcmKeyFromEnv } from './crypto/crypto.js';
import { TavilyKeyPool } from './tavily/keyPool.js';
import { RotatingTavilyClient } from './tavily/rotatingClient.js';
import { BraveKeyPool } from './brave/keyPool.js';
import { RotatingBraveClient } from './brave/rotatingClient.js';
import { registerAdminRoutes } from './admin/routes.js';
import { SessionRegistry } from './mcp/sessionTransport.js';
import { registerMcpRoutes } from './mcp/routes.js';
import { asyncHandler } from './asyncHandler.js';
import { renderLandingPage } from './landing.js';
import { ServerSettings } from './settings/serverSettings.js';

type CreateBridgeAppOptions = {
  host?: string;
  prisma?: PrismaClient;
};

const MAX_RETRIES = Number(process.env.MCP_MAX_RETRIES ?? '2');
const FIXED_COOLDOWN_MS = Number(process.env.MCP_COOLDOWN_MS ?? String(60_000));
const FALLBACK_TAVILY_KEY_SELECTION_STRATEGY = parseTavilyKeySelectionStrategy(process.env.TAVILY_KEY_SELECTION_STRATEGY);
const FALLBACK_SEARCH_SOURCE_MODE = parseSearchSourceMode(process.env.SEARCH_SOURCE_MODE, 'brave_prefer_tavily_fallback');

const BRAVE_OVERFLOW = parseBraveOverflowMode(process.env.BRAVE_OVERFLOW);
const BRAVE_MAX_QUEUE_MS = Number(process.env.BRAVE_MAX_QUEUE_MS ?? String(30_000));

export function createBridgeApp(options: CreateBridgeAppOptions = {}) {
  const host = options.host ?? process.env.HOST ?? '127.0.0.1';

  const sessions = new SessionRegistry();
  const lifetime = new AbortController();
  const app = Object.assign(createMcpExpressApp({ host }), {
    closeBridge: async (): Promise<void> => { await sessions.close(); }
  });
  app.set('trust proxy', 'loopback');

  // Serve static assets
  const __dirname = path.dirname(fileURLToPath(import.meta.url));

  // Serve the built landing page at / if present
  const landingPagePublic = path.resolve(__dirname, '../public');
  if (fs.existsSync(landingPagePublic)) {
    app.use('/', express.static(landingPagePublic, { index: 'index.html' }));
  }

  // Legacy /admin-ui route is intentionally unsupported.
  app.use('/admin-ui', (_req, res) => res.status(404).send('Not Found'));

  // Serve the built admin UI at /admin if present
  const adminUiDist = path.resolve(__dirname, '../../admin-ui/dist');
  if (fs.existsSync(adminUiDist)) {
    app.use('/admin', express.static(adminUiDist));
  }

  // Fallback landing page if static files not found
  app.get('/', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(
      renderLandingPage({
        githubUrl: 'https://github.com/ykq007/mcp-nexus',
        adminPath: '/admin',
        healthPath: '/health'
      })
    );
  });

  const configErrors: string[] = [];
  if (!process.env.DATABASE_URL) {
    configErrors.push('DATABASE_URL is required.');
  }
  const parsedKey = tryParseAes256GcmKeyFromEnv('KEY_ENCRYPTION_SECRET');
  if (!parsedKey.ok) {
    const errorMsg = parsedKey.error;
    configErrors.push(errorMsg);
  }

  if (!parsedKey.ok || configErrors.length > 0) {
    const detail = configErrors.length === 1 ? configErrors[0] : `${configErrors.length} configuration errors`;

    app.get('/health', (_req, res) => {
      res.status(500).json({ ok: false, error: 'Server misconfigured', detail, issues: configErrors });
    });

    app.all('/mcp', (_req, res) => {
      res.status(500).json({ error: 'Server misconfigured', detail, issues: configErrors });
    });

    app.use((_req, res) => {
      if (!res.headersSent) {
        res.status(500).json({ error: 'Server misconfigured', detail, issues: configErrors });
      }
    });

    return app;
  }

  let prisma: PrismaClient;
  try {
    prisma = options.prisma ?? new PrismaClient();
    app.closeBridge = async () => {
      lifetime.abort();
      await sessions.close();
      if (!options.prisma) await prisma.$disconnect();
    };
  } catch {
    app.get('/health', (_req, res) => {
      res.status(500).json({ ok: false, error: 'Database initialization failed' });
    });
    app.all('/mcp', (_req, res) => {
      res.status(500).json({ error: 'Database initialization failed' });
    });
    app.use((_req, res) => {
      if (!res.headersSent) {
        res.status(500).json({ error: 'Database initialization failed' });
      }
    });
    // eslint-disable-next-line no-console
    console.error('Database initialization failed');
    return app;
  }

  const encryptionKey = parsedKey.key;
  const serverSettings = new ServerSettings({
    prisma,
    fallbackStrategy: FALLBACK_TAVILY_KEY_SELECTION_STRATEGY,
    fallbackSearchSourceMode: FALLBACK_SEARCH_SOURCE_MODE
  });
  const pool = new TavilyKeyPool({
    prisma,
    encryptionKey,
    getSelectionStrategy: () => serverSettings.getTavilyKeySelectionStrategy()
  });
  const tavilyClient = new RotatingTavilyClient({
    pool,
    prisma,
    signal: lifetime.signal,
    maxRetries: MAX_RETRIES,
    fixedCooldownMs: FIXED_COOLDOWN_MS
  });

  // Brave key pool setup
  const bravePool = new BraveKeyPool({
    prisma,
    encryptionKey,
    getSelectionStrategy: () => serverSettings.getTavilyKeySelectionStrategy()
  });
  const braveClient = new RotatingBraveClient({
    pool: bravePool,
    prisma,
    maxRetries: MAX_RETRIES
  });

  registerAdminRoutes(app, prisma, { serverSettings });
  registerMcpRoutes(app, {
    prisma, sessions, pool, tavilyClient, braveClient, serverSettings,
    braveOverflow: BRAVE_OVERFLOW, braveMaxQueueMs: BRAVE_MAX_QUEUE_MS
  });

  app.get('/health', asyncHandler(async (_req, res) => {
    const active = await prisma.tavilyKey.count({ where: { status: 'active' } });
    res.json({ ok: true, activeKeys: active });
  }));

  const handleError: express.ErrorRequestHandler = (err: unknown, _req, res, _next) => {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    // Never echo parser errors, database details or upstream payloads.
    const status = err instanceof Error && 'status' in err ? err.status : undefined;
    if (status === 400 || status === 413 || status === 415) {
      res.status(status).json({ error: 'Invalid request body' });
      return;
    }
    res.status(500).json({ error: 'Internal server error' });
  };
  app.use(handleError);

  return app;
}

function parseBraveOverflowMode(raw: unknown, fallback: BraveOverflowMode = 'fallback_to_tavily'): BraveOverflowMode {
  if (typeof raw !== 'string') return fallback;
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'queue') return 'queue';
  if (normalized === 'error') return 'error';
  if (normalized === 'fallback_to_tavily' || normalized === 'fallback-to-tavily' || normalized === 'tavily') return 'fallback_to_tavily';
  return fallback;
}
