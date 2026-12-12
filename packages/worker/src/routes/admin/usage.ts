import { Hono } from 'hono';

import type { Env } from '../../env.js';
import { D1Client } from '../../db/d1.js';
import { positiveInt } from '../../utils/validation.js';

export const usage = new Hono<{ Bindings: Env }>();

usage.get('/usage', async (c) => {
  const page = positiveInt(c.req.query('page'), 1);
  const limit = Math.min(positiveInt(c.req.query('limit'), 50), 200);
  const toolName = c.req.query('toolName');
  const outcome = c.req.query('outcome');
  const clientTokenPrefix = c.req.query('clientTokenPrefix');
  const queryHash = c.req.query('queryHash');
  const dateFrom = c.req.query('dateFrom');
  const dateTo = c.req.query('dateTo');
  const order = c.req.query('order') === 'asc' ? 'asc' : 'desc';

  const db = new D1Client(c.env.DB);
  const offset = (page - 1) * limit;
  if (!Number.isSafeInteger(offset)) return c.json({ error: 'Invalid page' }, 400);

  const { logs, totalItems } = await db.getCombinedUsageLogs({
    toolName: toolName || undefined,
    outcome: outcome || undefined,
    clientTokenPrefix: clientTokenPrefix || undefined,
    queryHash: queryHash || undefined,
    dateFrom: dateFrom || undefined,
    dateTo: dateTo || undefined,
    order,
    limit,
    offset
  });

  const totalPages = Math.ceil(totalItems / limit);

  return c.json({
    logs,
    pagination: {
      totalItems,
      totalPages,
      currentPage: page,
      limit
    }
  });
});

usage.get('/usage/summary', async (c) => {
  const dateFrom = c.req.query('dateFrom');
  const dateTo = c.req.query('dateTo');

  const db = new D1Client(c.env.DB);

  const summary = await db.getCombinedUsageSummary({
    dateFrom: dateFrom || undefined,
    dateTo: dateTo || undefined
  });

  return c.json({
    total: summary.total,
    byTool: summary.byTool,
    topQueries: summary.topQueries
  });
});

// Real-time metrics endpoint for dashboard
usage.get('/metrics', async (c) => {
  const db = new D1Client(c.env.DB);
  const now = new Date();
  const oneMinuteAgo = new Date(now.getTime() - 60_000).toISOString();
  const oneHourAgo = new Date(now.getTime() - 3600_000).toISOString();

  const [
    tavilyKeys,
    braveKeys,
    clientTokens,
    tavilyRecentResult,
    braveRecentResult,
    tavilyHourlyResult,
    braveHourlyResult,
    recentErrors
  ] = await Promise.all([
    db.getTavilyKeys(),
    db.getBraveKeys(),
    db.getClientTokens(),
    c.env.DB.prepare('SELECT COUNT(*) as count FROM TavilyToolUsage WHERE timestamp >= ?').bind(oneMinuteAgo).first<{ count: number }>(),
    c.env.DB.prepare('SELECT COUNT(*) as count FROM BraveToolUsage WHERE timestamp >= ?').bind(oneMinuteAgo).first<{ count: number }>(),
    c.env.DB.prepare('SELECT COUNT(*) as count FROM TavilyToolUsage WHERE timestamp >= ?').bind(oneHourAgo).first<{ count: number }>(),
    c.env.DB.prepare('SELECT COUNT(*) as count FROM BraveToolUsage WHERE timestamp >= ?').bind(oneHourAgo).first<{ count: number }>(),
    c.env.DB.prepare(`
      SELECT id, toolName, errorMessage, timestamp
      FROM (
        SELECT id, toolName, errorMessage, timestamp FROM TavilyToolUsage WHERE outcome = 'error' AND timestamp >= ?
        UNION ALL
        SELECT id, toolName, errorMessage, timestamp FROM BraveToolUsage WHERE outcome = 'error' AND timestamp >= ?
      )
      ORDER BY timestamp DESC
      LIMIT 5
    `).bind(oneHourAgo, oneHourAgo).all<{ id: string; toolName: string; errorMessage: string | null; timestamp: string }>()
  ]);

  const activeKeys = tavilyKeys.filter((k) => k.status === 'active').length +
                     braveKeys.filter((k) => k.status === 'active').length;
  const unhealthyKeys = tavilyKeys.filter((k) => k.status === 'invalid' || k.status === 'cooldown').length +
                        braveKeys.filter((k) => k.status === 'invalid').length;
  const activeTokens = clientTokens.filter(t =>
    !t.revokedAt && (t.expiresAt == null || Date.parse(t.expiresAt) > now.getTime())
  ).length;

  return c.json({
    requestsPerMinute: (tavilyRecentResult?.count ?? 0) + (braveRecentResult?.count ?? 0),
    requestsPerHour: (tavilyHourlyResult?.count ?? 0) + (braveHourlyResult?.count ?? 0),
    activeTokens,
    keyPool: {
      total: tavilyKeys.length + braveKeys.length,
      active: activeKeys,
      unhealthy: unhealthyKeys,
      tavily: {
        total: tavilyKeys.length,
        active: tavilyKeys.filter((k) => k.status === 'active').length,
        cooldown: tavilyKeys.filter((k) => k.status === 'cooldown').length,
        invalid: tavilyKeys.filter((k) => k.status === 'invalid').length
      },
      brave: {
        total: braveKeys.length,
        active: braveKeys.filter((k) => k.status === 'active').length,
        invalid: braveKeys.filter((k) => k.status === 'invalid').length
      }
    },
    recentErrors: (recentErrors.results ?? []).map((e: { id: string; toolName: string; errorMessage: string | null; timestamp: string }) => ({
      id: e.id,
      toolName: e.toolName,
      errorMessage: e.errorMessage,
      timestamp: e.timestamp
    })),
    timestamp: now.toISOString()
  });
});

// Cost estimation endpoint
// Tavily credit costs: search=1, extract=1, crawl=2, map=1, research=5
usage.get('/cost-estimate', async (c) => {
  const dateFromRaw = c.req.query('dateFrom');
  const dateToRaw = c.req.query('dateTo');

  const now = new Date();
  const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

  const dateFrom = dateFromRaw ? new Date(dateFromRaw) : thirtyDaysAgo;
  const dateTo = dateToRaw ? new Date(dateToRaw) : now;

  if (!Number.isFinite(dateFrom.getTime()) || !Number.isFinite(dateTo.getTime()) || dateFrom > dateTo) {
    return c.json({ error: 'Invalid date range' }, 400);
  }
  const dateFromIso = dateFrom.toISOString();
  const dateToIso = dateTo.toISOString();

  // Get usage counts grouped by tool
  const tavilyUsageResult = await c.env.DB.prepare(`
    SELECT toolName, COUNT(*) as count
    FROM TavilyToolUsage
    WHERE timestamp >= ? AND timestamp <= ? AND outcome = 'success'
    GROUP BY toolName
  `).bind(dateFromIso, dateToIso).all<{ toolName: string; count: number }>();

  const braveUsageResult = await c.env.DB.prepare(`
    SELECT toolName, COUNT(*) as count
    FROM BraveToolUsage
    WHERE timestamp >= ? AND timestamp <= ? AND outcome = 'success'
    GROUP BY toolName
  `).bind(dateFromIso, dateToIso).all<{ toolName: string; count: number }>();

  // Tavily credit costs per tool
  const tavilyCostMap: Record<string, number> = {
    tavily_search: 1,
    tavily_extract: 1,
    tavily_crawl: 2,
    tavily_map: 1,
    tavily_research: 5
  };

  let tavilyTotalCredits = 0;
  const tavilyBreakdown = (tavilyUsageResult.results ?? []).map(item => {
    const cost = tavilyCostMap[item.toolName] ?? 1;
    const credits = item.count * cost;
    tavilyTotalCredits += credits;
    return {
      toolName: item.toolName,
      count: item.count,
      creditCost: cost,
      totalCredits: credits
    };
  });

  // Brave is usage-based, estimate $0.003/request for Pro tier
  let braveTotalRequests = 0;
  const braveBreakdown = (braveUsageResult.results ?? []).map(item => {
    braveTotalRequests += item.count;
    return {
      toolName: item.toolName,
      count: item.count
    };
  });
  const braveEstimatedCostUsd = braveTotalRequests * 0.003;

  return c.json({
    period: {
      from: dateFrom.toISOString(),
      to: dateTo.toISOString()
    },
    tavily: {
      totalCredits: tavilyTotalCredits,
      breakdown: tavilyBreakdown
    },
    brave: {
      totalRequests: braveTotalRequests,
      estimatedCostUsd: Math.round(braveEstimatedCostUsd * 100) / 100,
      breakdown: braveBreakdown
    },
    summary: {
      tavilyCreditsUsed: tavilyTotalCredits,
      braveRequestsMade: braveTotalRequests,
      braveEstimatedCostUsd: Math.round(braveEstimatedCostUsd * 100) / 100
    }
  });
});
