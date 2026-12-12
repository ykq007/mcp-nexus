import type { D1Database } from '@cloudflare/workers-types';

/**
 * D1 Database helper for MCP Nexus
 * Direct SQL queries instead of Prisma for simpler deployment
 */

// Type definitions matching the database schema
export interface TavilyKey {
  id: string;
  label: string;
  keyEncrypted: ArrayBuffer;
  keyMasked: string | null;
  status: string;
  cooldownUntil: string | null;
  lastUsedAt: string | null;
  failureScore: number;
  creditsRemaining: number | null;
  creditsCheckedAt: string | null;
  creditsExpiresAt: string | null;
  creditsKeyUsage: number | null;
  creditsKeyLimit: number | null;
  creditsKeyRemaining: number | null;
  creditsAccountPlanUsage: number | null;
  creditsAccountPlanLimit: number | null;
  creditsAccountPaygoUsage: number | null;
  creditsAccountPaygoLimit: number | null;
  creditsAccountRemaining: number | null;
  creditsRefreshLockUntil: string | null;
  creditsRefreshLockId: string | null;
  createdAt: string;
  updatedAt: string;
}

// SQL identifiers come exclusively from this list, never from a request body.
const tavilyUpdates = [
  'label', 'status', 'cooldownUntil', 'creditsCheckedAt', 'creditsRemaining',
  'creditsKeyUsage', 'creditsKeyLimit', 'creditsKeyRemaining', 'creditsAccountPlanUsage',
  'creditsAccountPlanLimit', 'creditsAccountPaygoUsage', 'creditsAccountPaygoLimit', 'creditsAccountRemaining',
] as const satisfies readonly (keyof TavilyKey)[];

export interface BraveKey {
  id: string;
  label: string;
  keyEncrypted: ArrayBuffer;
  keyMasked: string | null;
  status: string;
  lastUsedAt: string | null;
  failureScore: number;
  createdAt: string;
  updatedAt: string;
}

export interface ClientToken {
  id: string;
  description: string | null;
  tokenPrefix: string;
  tokenHash: ArrayBuffer;
  tokenEncrypted: ArrayBuffer | null;
  scopesJson: string;
  allowedTools: string | null;
  rateLimit: number | null;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

interface ServerSetting {
  key: string;
  value: string;
  createdAt: string;
  updatedAt: string;
}

interface CombinedUsageLog {
  id: string;
  timestamp: string;
  toolName: string;
  outcome: string;
  latencyMs: number | null;
  clientTokenId: string;
  clientTokenPrefix: string | null;
  upstreamKeyId: string | null;
  queryHash: string | null;
  queryPreview: string | null;
  argsJson: string;
  errorMessage: string | null;
}

interface UsageQueryFilters {
  toolName?: string;
  outcome?: string;
  clientTokenPrefix?: string;
  queryHash?: string;
  dateFrom?: string;
  dateTo?: string;
}

interface CombinedUsageResult {
  logs: CombinedUsageLog[];
  totalItems: number;
}

interface UsageSummaryResult {
  total: number;
  byTool: { toolName: string; count: number }[];
  topQueries: { queryHash: string | null; queryPreview: string | null; count: number }[];
}

/**
 * Generate CUID-like IDs
 */
export function generateId(): string {
  const timestamp = Date.now().toString(36);
  const randomPart = Math.random().toString(36).substring(2, 10);
  return `c${timestamp}${randomPart}`;
}

/**
 * D1 Database wrapper with typed queries
 */
export class D1Client {
  constructor(private db: D1Database) {}

  // ============ Tavily Keys ============

  async getTavilyKeys(): Promise<TavilyKey[]> {
    const result = await this.db.prepare(`
      SELECT id, label, keyEncrypted, keyMasked, status, cooldownUntil,
             lastUsedAt, failureScore, creditsRemaining, creditsCheckedAt, creditsExpiresAt,
             creditsKeyUsage, creditsKeyLimit, creditsKeyRemaining,
             creditsAccountPlanUsage, creditsAccountPlanLimit,
             creditsAccountPaygoUsage, creditsAccountPaygoLimit, creditsAccountRemaining,
             creditsRefreshLockUntil, creditsRefreshLockId,
             createdAt, updatedAt
      FROM TavilyKey
      ORDER BY createdAt DESC
    `).all<TavilyKey>();
    return result.results;
  }

  async getTavilyKeyById(id: string): Promise<TavilyKey | null> {
    const result = await this.db.prepare(`
      SELECT * FROM TavilyKey WHERE id = ?
    `).bind(id).first<TavilyKey>();
    return result;
  }

  // Reserve a key atomically: separate SELECT/UPDATE calls can hand concurrent
  // requests the same least-recently-used key. Never revive disabled keys.
  async takeTavilyKey(strategy: 'round_robin' | 'random') {
    const now = new Date().toISOString();
    const order = strategy === 'random' ? 'random()' : 'lastUsedAt ASC NULLS FIRST, id ASC';
    return this.db.prepare(`
      UPDATE TavilyKey SET status = 'active', cooldownUntil = NULL, lastUsedAt = ?, updatedAt = ?
      WHERE id = (
        SELECT id FROM TavilyKey
        WHERE (status = 'active' AND (cooldownUntil IS NULL OR cooldownUntil <= ?))
           OR (status = 'cooldown' AND cooldownUntil IS NOT NULL AND cooldownUntil <= ?)
        ORDER BY ${order} LIMIT 1
      ) RETURNING id, keyEncrypted
    `).bind(now, now, now, now).first<Pick<TavilyKey, 'id' | 'keyEncrypted'>>();
  }

  async createTavilyKey(data: {
    id: string;
    label: string;
    keyEncrypted: ArrayBuffer;
    keyMasked: string;
    status?: string;
    cooldownUntil?: string | null;
  }): Promise<void> {
    const now = new Date().toISOString();
    const status = data.status || 'active';
    const cooldownUntil = data.cooldownUntil || null;

    await this.db.prepare(`
      INSERT INTO TavilyKey (id, label, keyEncrypted, keyMasked, status, cooldownUntil, failureScore, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)
    `).bind(data.id, data.label, data.keyEncrypted, data.keyMasked, status, cooldownUntil, now, now).run();
  }

  async updateTavilyKey(
    id: string,
    data: Partial<Pick<TavilyKey, typeof tavilyUpdates[number]>>,
    onlyIfActive = false,
  ): Promise<void> {
    const fields = tavilyUpdates.filter(field => data[field] !== undefined);
    if (!fields.length) return;
    const updates = fields.map(field => `${field} = ?`);
    const values = fields.map(field => data[field]);
    // A late provider failure must not undo a concurrent manual disable.
    const guard = onlyIfActive ? "AND status = 'active'" : '';
    await this.db.prepare(`
      UPDATE TavilyKey SET ${updates.join(', ')}, updatedAt = ? WHERE id = ? ${guard}
    `).bind(...values, new Date().toISOString(), id).run();
  }

  async tryAcquireTavilyCreditsRefreshLock(id: string, lockMs: number): Promise<string | null> {
    const now = new Date();
    const nowIso = now.toISOString();
    const lockUntilIso = new Date(now.getTime() + Math.max(1, lockMs)).toISOString();
    const lockId = generateId();

    const lock = await this.db.prepare(`
      UPDATE TavilyKey
      SET creditsRefreshLockUntil = ?, creditsRefreshLockId = ?, updatedAt = ?
      WHERE id = ?
        AND (creditsRefreshLockUntil IS NULL OR creditsRefreshLockUntil < ?)
      RETURNING creditsRefreshLockId
    `).bind(lockUntilIso, lockId, nowIso, id, nowIso).first<{ creditsRefreshLockId: string }>();
    return lock?.creditsRefreshLockId ?? null;
  }

  async releaseTavilyCreditsRefreshLock(id: string, lockId: string): Promise<void> {
    await this.db.prepare(`
      UPDATE TavilyKey
      SET creditsRefreshLockUntil = NULL, creditsRefreshLockId = NULL, updatedAt = ?
      WHERE id = ? AND creditsRefreshLockId = ?
    `).bind(new Date().toISOString(), id, lockId).run();
  }


  async deleteTavilyKey(id: string): Promise<void> {
    await this.db.prepare(`DELETE FROM TavilyKey WHERE id = ?`).bind(id).run();
  }

  // ============ Brave Keys ============

  async getBraveKeys(): Promise<BraveKey[]> {
    const result = await this.db.prepare(`
      SELECT id, label, keyEncrypted, keyMasked, status, lastUsedAt,
             failureScore, createdAt, updatedAt
      FROM BraveKey
      ORDER BY createdAt DESC
    `).all<BraveKey>();
    return result.results;
  }

  async takeBraveKey() {
    const now = new Date().toISOString();
    return this.db.prepare(`
      UPDATE BraveKey SET lastUsedAt = ?, updatedAt = ?
      WHERE id = (
        SELECT id FROM BraveKey WHERE status = 'active'
        ORDER BY lastUsedAt ASC NULLS FIRST, id ASC LIMIT 1
      ) RETURNING id, keyEncrypted
    `).bind(now, now).first<Pick<BraveKey, 'id' | 'keyEncrypted'>>();
  }

  async getBraveKeyById(id: string): Promise<BraveKey | null> {
    const result = await this.db.prepare(`
      SELECT * FROM BraveKey WHERE id = ?
    `).bind(id).first<BraveKey>();
    return result;
  }

  async createBraveKey(data: {
    id: string;
    label: string;
    keyEncrypted: ArrayBuffer;
    keyMasked: string;
    status?: string;
  }): Promise<void> {
    const now = new Date().toISOString();
    const status = data.status || 'active';

    await this.db.prepare(`
      INSERT INTO BraveKey (id, label, keyEncrypted, keyMasked, status, failureScore, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, 0, ?, ?)
    `).bind(data.id, data.label, data.keyEncrypted, data.keyMasked, status, now, now).run();
  }

  async updateBraveKey(id: string, data: Pick<BraveKey, 'status'>, onlyIfActive = false): Promise<void> {
    const guard = onlyIfActive ? "AND status = 'active'" : '';
    await this.db.prepare(`
      UPDATE BraveKey SET status = ?, updatedAt = ? WHERE id = ? ${guard}
    `).bind(data.status, new Date().toISOString(), id).run();
  }

  async deleteBraveKey(id: string): Promise<void> {
    await this.db.prepare(`DELETE FROM BraveKey WHERE id = ?`).bind(id).run();
  }

  // ============ Client Tokens ============

  async getClientTokens() {
    const result = await this.db.prepare(`
      SELECT id, description, tokenPrefix, scopesJson, allowedTools, rateLimit,
             expiresAt, revokedAt, createdAt
      FROM ClientToken
      ORDER BY createdAt DESC
    `).all<Omit<ClientToken, 'tokenHash' | 'tokenEncrypted'>>();
    return result.results;
  }

  async getClientTokenById(id: string): Promise<ClientToken | null> {
    const result = await this.db.prepare(`
      SELECT * FROM ClientToken WHERE id = ?
    `).bind(id).first<ClientToken>();
    return result;
  }

  async getClientTokenByPrefix(prefix: string) {
    const result = await this.db.prepare(`
      SELECT id, tokenPrefix, tokenHash, allowedTools, rateLimit, expiresAt, revokedAt
      FROM ClientToken WHERE tokenPrefix = ?
    `).bind(prefix).first<Pick<ClientToken,
      'id' | 'tokenPrefix' | 'tokenHash' | 'allowedTools' | 'rateLimit' | 'expiresAt' | 'revokedAt'
    >>();
    return result;
  }

  async createClientToken(data: {
    id: string;
    description?: string;
    tokenPrefix: string;
    tokenHash: ArrayBuffer;
    tokenEncrypted?: ArrayBuffer | null;
    expiresAt?: string;
    allowedTools?: string | null;  // Phase 3.4: JSON string or null
    rateLimit?: number | null;     // Phase 3.5: requests per minute or null
  }): Promise<void> {
    const now = new Date().toISOString();
    await this.db.prepare(`
      INSERT INTO ClientToken (id, description, tokenPrefix, tokenHash, tokenEncrypted, scopesJson, allowedTools, rateLimit, expiresAt, createdAt)
      VALUES (?, ?, ?, ?, ?, '[]', ?, ?, ?, ?)
    `).bind(
      data.id,
      data.description || null,
      data.tokenPrefix,
      data.tokenHash,
      data.tokenEncrypted ?? null,
      data.allowedTools ?? null,
      data.rateLimit ?? null,
      data.expiresAt || null,
      now
    ).run();
  }

  async revokeClientToken(id: string): Promise<void> {
    const now = new Date().toISOString();
    await this.db.prepare(`
      UPDATE ClientToken SET revokedAt = ? WHERE id = ?
    `).bind(now, id).run();
  }

  // ============ Server Settings ============

  async getServerSettings(): Promise<ServerSetting[]> {
    const result = await this.db.prepare(`
      SELECT * FROM ServerSetting
    `).all<ServerSetting>();
    return result.results;
  }

  async saveSettings(updates: [string, string][]): Promise<void> {
    if (!updates.length) return;
    const now = new Date().toISOString();
    const statement = this.db.prepare(`
      INSERT INTO ServerSetting (key, value, createdAt, updatedAt)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updatedAt = excluded.updatedAt
    `);
    await this.db.batch(updates.map(([key, value]) => statement.bind(key, value, now, now)));
  }

  // ============ Usage Logs ============

  async insertUsageLog(provider: 'brave' | 'tavily', data: CombinedUsageLog): Promise<void> {
    const table = provider === 'tavily' ? 'TavilyToolUsage' : 'BraveToolUsage';
    await this.db.prepare(`
      INSERT INTO ${table} (id, timestamp, toolName, outcome, latencyMs,
        clientTokenId, clientTokenPrefix, upstreamKeyId,
        queryHash, queryPreview, argsJson, errorMessage)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      data.id, data.timestamp, data.toolName, data.outcome, data.latencyMs,
      data.clientTokenId, data.clientTokenPrefix, data.upstreamKeyId,
      data.queryHash, data.queryPreview, data.argsJson, data.errorMessage
    ).run();
  }

  private buildUsageWhere(filters: UsageQueryFilters): { clause: string; params: unknown[] } {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (filters.toolName) {
      conditions.push('toolName = ?');
      params.push(filters.toolName);
    }
    if (filters.outcome) {
      conditions.push('outcome = ?');
      params.push(filters.outcome);
    }
    if (filters.clientTokenPrefix) {
      conditions.push('instr(clientTokenPrefix, ?) > 0');
      params.push(filters.clientTokenPrefix);
    }
    if (filters.queryHash) {
      conditions.push('queryHash = ?');
      params.push(filters.queryHash);
    }
    if (filters.dateFrom) {
      conditions.push('datetime(timestamp) >= datetime(?)');
      params.push(filters.dateFrom);
    }
    if (filters.dateTo) {
      conditions.push('datetime(timestamp) <= datetime(?)');
      params.push(filters.dateTo);
    }

    return {
      clause: conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '',
      params
    };
  }

  async getCombinedUsageLogs(
    filters: UsageQueryFilters & { limit?: number; offset?: number; order?: 'asc' | 'desc' } = {}
  ): Promise<CombinedUsageResult> {
    const { limit = 100, offset = 0, order = 'desc', ...whereFilters } = filters;
    const { clause, params } = this.buildUsageWhere(whereFilters);
    const orderDirection = order === 'asc' ? 'ASC' : 'DESC';

    const logsResult = await this.db.prepare(`
      SELECT id, timestamp, toolName, outcome, latencyMs,
             clientTokenId, clientTokenPrefix, upstreamKeyId,
             queryHash, queryPreview, argsJson, errorMessage
      FROM (
        SELECT id, timestamp, toolName, outcome, latencyMs,
               clientTokenId, clientTokenPrefix, upstreamKeyId,
               queryHash, queryPreview, argsJson, errorMessage
        FROM TavilyToolUsage
        ${clause}
        UNION ALL
        SELECT id, timestamp, toolName, outcome, latencyMs,
               clientTokenId, clientTokenPrefix, upstreamKeyId,
               queryHash, queryPreview, argsJson, errorMessage
        FROM BraveToolUsage
        ${clause}
      ) AS merged
      ORDER BY timestamp ${orderDirection}
      LIMIT ? OFFSET ?
    `).bind(...params, ...params, limit, offset).all<CombinedUsageLog>();

    const totalResult = await this.db.prepare(`
      SELECT
        (
          (SELECT COUNT(*) FROM TavilyToolUsage ${clause})
          +
          (SELECT COUNT(*) FROM BraveToolUsage ${clause})
        ) AS totalItems
    `).bind(...params, ...params).first<{ totalItems: number | string | null }>();

    return {
      logs: logsResult.results,
      totalItems: Number(totalResult?.totalItems ?? 0)
    };
  }

  async getCombinedUsageSummary(filters: UsageQueryFilters = {}): Promise<UsageSummaryResult> {
    const { clause, params } = this.buildUsageWhere(filters);

    const totalResult = await this.db.prepare(`
      SELECT
        (
          (SELECT COUNT(*) FROM TavilyToolUsage ${clause})
          +
          (SELECT COUNT(*) FROM BraveToolUsage ${clause})
        ) AS totalItems
    `).bind(...params, ...params).first<{ totalItems: number | string | null }>();

    const byToolResult = await this.db.prepare(`
      SELECT toolName, COUNT(*) AS count
      FROM (
        SELECT toolName FROM TavilyToolUsage ${clause}
        UNION ALL
        SELECT toolName FROM BraveToolUsage ${clause}
      ) AS merged
      GROUP BY toolName
      ORDER BY count DESC
    `).bind(...params, ...params).all<{ toolName: string; count: number | string }>();

    const topQueriesResult = await this.db.prepare(`
      SELECT queryHash, MAX(queryPreview) AS queryPreview, COUNT(*) AS count
      FROM (
        SELECT queryHash, queryPreview FROM TavilyToolUsage ${clause}
        UNION ALL
        SELECT queryHash, queryPreview FROM BraveToolUsage ${clause}
      ) AS merged
      WHERE queryHash IS NOT NULL
      GROUP BY queryHash
      ORDER BY count DESC
      LIMIT 20
    `).bind(...params, ...params).all<{ queryHash: string | null; queryPreview: string | null; count: number | string }>();

    return {
      total: Number(totalResult?.totalItems ?? 0),
      byTool: byToolResult.results.map((row) => ({ toolName: row.toolName, count: Number(row.count) })),
      topQueries: topQueriesResult.results.map((row) => ({ queryHash: row.queryHash, queryPreview: row.queryPreview, count: Number(row.count) }))
    };
  }

  // ============ Audit Logs ============

  async createAuditLog(input: {
    actorAdminId?: string | null;
    eventType: string;
    outcome: string;
    resourceType?: string | null;
    resourceId?: string | null;
    ip?: string | null;
    userAgent?: string | null;
    detailsJson: string;
  }): Promise<void> {
    const id = generateId();
    const timestamp = new Date().toISOString();
    await this.db.prepare(`
      INSERT INTO AuditLog (id, timestamp, actorAdminId, eventType, resourceType, resourceId, outcome, ip, userAgent, detailsJson)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      id,
      timestamp,
      input.actorAdminId ?? null,
      input.eventType,
      input.resourceType ?? null,
      input.resourceId ?? null,
      input.outcome,
      input.ip ?? null,
      input.userAgent ?? null,
      input.detailsJson
    ).run();
  }
}
