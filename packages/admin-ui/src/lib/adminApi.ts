import { createAdminRequest } from '../browser/adminHttp';
export { AdminApiError } from '../browser/adminHttp';

export type TavilyKeyStatus = 'active' | 'disabled' | 'cooldown' | 'invalid';
export type BraveKeyStatus = 'active' | 'disabled' | 'invalid';
export type SearchSourceMode = 'tavily_only' | 'brave_only' | 'combined' | 'brave_prefer_tavily_fallback';

export type TavilyKeyDto = {
  id: string;
  label: string;
  maskedKey: string | null;
  status: TavilyKeyStatus;
  cooldownUntil: string | null;
  lastUsedAt: string | null;
  createdAt: string;
  remainingCredits: number | null;
  totalCredits: number | null;
  lastCheckedAt: string | null;
};

export type ClientTokenDto = {
  id: string;
  tokenPrefix: string;
  description: string | null;
  allowedTools: string[] | null;
  rateLimit: { requestsPerMinute: number } | null;
  revokedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
};

export type BraveKeyDto = {
  id: string;
  label: string;
  maskedKey: string | null;
  status: BraveKeyStatus;
  lastUsedAt: string | null;
  createdAt: string;
};

export type TavilyToolUsageDto = {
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
  argsJson: unknown;
  errorMessage: string | null;
};

export type PaginationDto = {
  totalItems: number;
  totalPages: number;
  currentPage: number;
  limit: number;
};

export type TavilyToolUsageResponseDto = {
  logs: TavilyToolUsageDto[];
  pagination: PaginationDto;
};

export type TavilyToolUsageFilters = {
  page?: number;
  limit?: number;
  toolName?: string;
  outcome?: string;
  clientTokenPrefix?: string;
  queryHash?: string;
  dateFrom?: string;
  dateTo?: string;
  order?: 'asc' | 'desc';
};

export type TavilyToolUsageSummaryDto = {
  total: number;
  byTool: { toolName: string; count: number }[];
  topQueries: { queryHash: string | null; queryPreview: string | null; count: number }[];
};

export type MetricsDto = {
  requestsPerMinute: number;
  requestsPerHour: number;
  activeTokens: number;
  keyPool: {
    total: number;
    active: number;
    unhealthy: number;
    tavily: {
      total: number;
      active: number;
      cooldown: number;
      invalid: number;
    };
    brave: {
      total: number;
      active: number;
      invalid: number;
    };
  };
  recentErrors: Array<{
    id: string;
    toolName: string;
    errorMessage: string | null;
    timestamp: string;
  }>;
  timestamp: string;
};

export type ServerInfoDto = {
  tavilyKeySelectionStrategy: 'round_robin' | 'random';
  searchSourceMode: SearchSourceMode;
  braveSearchEnabled: boolean;
  researchEnabled: boolean;
};

export type CostEstimateDto = {
  period: {
    from: string;
    to: string;
  };
  tavily: {
    totalCredits: number;
    breakdown: Array<{
      toolName: string;
      count: number;
      creditCost: number;
      totalCredits: number;
    }>;
  };
  brave: {
    totalRequests: number;
    estimatedCostUsd: number;
    breakdown: Array<{
      toolName: string;
      count: number;
    }>;
  };
  summary: {
    tavilyCreditsUsed: number;
    braveRequestsMade: number;
    braveEstimatedCostUsd: number;
  };
};

export type KeyExportDto = {
  schemaVersion: 1;
  exportedAt: string;
  tavily?: Array<{
    id: string;
    label: string;
    apiKey: string;
    maskedKey: string | null;
    status: TavilyKeyStatus;
    cooldownUntil: string | null;
    lastUsedAt: string | null;
    createdAt: string;
    [key: string]: unknown;
  }>;
  brave?: Array<{
    id: string;
    label: string;
    apiKey: string;
    maskedKey: string | null;
    status: BraveKeyStatus;
    lastUsedAt: string | null;
    createdAt: string;
    [key: string]: unknown;
  }>;
  decryptErrors?: Array<{
    provider: 'tavily' | 'brave';
    id: string;
    label: string;
    error: string;
  }>;
};

export type BatchImportResult = {
  ok: boolean;
  summary: {
    tavily: { total: number; imported: number; failed: number; renamed: number; skipped: number };
    brave: { total: number; imported: number; failed: number; renamed: number; skipped: number };
    total: number;
    imported: number;
    failed: number;
    renamed: number;
    skipped: number;
  };
  renamed: Array<{ provider: 'tavily' | 'brave'; from: string; to: string }>;
  skipped: Array<{ provider: 'tavily' | 'brave'; label: string; reason: string }>;
  errors: Array<{ provider: 'tavily' | 'brave'; index: number; label: string; error: string }>;
};

type AdminApiConfig = {
  baseUrl: string;
  adminToken: string;
};

export type AdminApi = {
  getServerInfo: (signal?: AbortSignal) => Promise<ServerInfoDto>;
  updateServerInfo: (input: Partial<Pick<ServerInfoDto, 'tavilyKeySelectionStrategy' | 'searchSourceMode' | 'researchEnabled'>>) => Promise<ServerInfoDto & { ok: true }>;

  getMetrics: (signal?: AbortSignal) => Promise<MetricsDto>;

  listKeys: (signal?: AbortSignal) => Promise<TavilyKeyDto[]>;
  createKey: (input: { label: string; apiKey: string }) => Promise<{ id: string }>;
  revealKey: (id: string, signal?: AbortSignal) => Promise<{ apiKey: string }>;
  updateKeyStatus: (id: string, status: TavilyKeyStatus) => Promise<{ ok: true }>;
  deleteKey: (id: string) => Promise<{ ok: true }>;
  refreshKeyCredits: (id: string) => Promise<{ remainingCredits: number; totalCredits: number }>;
  syncAllKeyCredits: () => Promise<{ ok: true; total: number; success: number; failed: number }>;

  listBraveKeys: (signal?: AbortSignal) => Promise<BraveKeyDto[]>;
  createBraveKey: (input: { label: string; apiKey: string }) => Promise<{ id: string }>;
  revealBraveKey: (id: string, signal?: AbortSignal) => Promise<{ apiKey: string }>;
  updateBraveKeyStatus: (id: string, status: BraveKeyStatus) => Promise<{ ok: true }>;
  deleteBraveKey: (id: string) => Promise<{ ok: true }>;

  listTokens: (signal?: AbortSignal) => Promise<ClientTokenDto[]>;
  createToken: (input: {
    description?: string;
    expiresInSeconds?: number;
    allowedTools?: string[];
    rateLimit?: { requestsPerMinute: number };
  }) => Promise<{ id: string; token: string }>;
  revealToken: (id: string, signal?: AbortSignal) => Promise<{ token: string }>;
  revokeToken: (id: string) => Promise<{ ok: true }>;
  deleteToken: (id: string) => Promise<{ ok: true }>;

  listUsage: (filters?: TavilyToolUsageFilters, signal?: AbortSignal) => Promise<TavilyToolUsageResponseDto>;
  getUsageSummary: (filters?: { dateFrom?: string; dateTo?: string }, signal?: AbortSignal) => Promise<TavilyToolUsageSummaryDto>;
  getCostEstimate: (filters?: { dateFrom?: string; dateTo?: string }, signal?: AbortSignal) => Promise<CostEstimateDto>;

  exportKeys: () => Promise<KeyExportDto>;
  importKeys: (payload: KeyExportDto) => Promise<BatchImportResult>;
};

export function createAdminApi(
  config: AdminApiConfig,
  opts: {
    fetchImpl?: typeof fetch;
    onAuthFailure?: () => void;
  } = {}
): AdminApi {
  const requestJson = createAdminRequest(config, opts);

  return {
    getServerInfo: (signal) => requestJson('/admin/api/server-info', { signal }),
    updateServerInfo: (input) => requestJson('/admin/api/server-info', { method: 'PATCH', body: JSON.stringify(input) }),

    getMetrics: (signal) => requestJson('/admin/api/metrics', { signal }),

    listKeys: (signal) => requestJson('/admin/api/keys', { signal }),
    createKey: (input) => requestJson('/admin/api/keys', { method: 'POST', body: JSON.stringify(input) }),
    revealKey: (id, signal) => requestJson(`/admin/api/keys/${encodeURIComponent(id)}/reveal`, { signal }),
    updateKeyStatus: (id, status) =>
      requestJson(`/admin/api/keys/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ status }) }),
    deleteKey: (id) => requestJson(`/admin/api/keys/${encodeURIComponent(id)}`, { method: 'DELETE', body: '{}' }),
    refreshKeyCredits: (id) => requestJson(`/admin/api/keys/${encodeURIComponent(id)}/refresh-credits`, { method: 'POST', body: '{}' }),
    syncAllKeyCredits: () => requestJson('/admin/api/keys/sync-credits', { method: 'POST', body: '{}' }),

    listBraveKeys: (signal) => requestJson('/admin/api/brave-keys', { signal }),
    createBraveKey: (input) => requestJson('/admin/api/brave-keys', { method: 'POST', body: JSON.stringify(input) }),
    revealBraveKey: (id, signal) => requestJson(`/admin/api/brave-keys/${encodeURIComponent(id)}/reveal`, { signal }),
    updateBraveKeyStatus: (id, status) =>
      requestJson(`/admin/api/brave-keys/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ status }) }),
    deleteBraveKey: (id) => requestJson(`/admin/api/brave-keys/${encodeURIComponent(id)}`, { method: 'DELETE', body: '{}' }),

    listTokens: (signal) => requestJson('/admin/api/tokens', { signal }),
    createToken: (input) => requestJson('/admin/api/tokens', { method: 'POST', body: JSON.stringify(input) }),
    revealToken: (id, signal) => requestJson(`/admin/api/tokens/${encodeURIComponent(id)}/reveal`, { signal }),
    revokeToken: (id) => requestJson(`/admin/api/tokens/${encodeURIComponent(id)}/revoke`, { method: 'POST', body: '{}' }),
    deleteToken: (id) => requestJson(`/admin/api/tokens/${encodeURIComponent(id)}`, { method: 'DELETE', body: '{}' }),

    listUsage: (filters = {}, signal) => {
      const params = new URLSearchParams();
      if (filters.page) params.set('page', filters.page.toString());
      if (filters.limit) params.set('limit', filters.limit.toString());
      if (filters.toolName) params.set('toolName', filters.toolName);
      if (filters.outcome) params.set('outcome', filters.outcome);
      if (filters.clientTokenPrefix) params.set('clientTokenPrefix', filters.clientTokenPrefix);
      if (filters.queryHash) params.set('queryHash', filters.queryHash);
      if (filters.dateFrom) params.set('dateFrom', filters.dateFrom);
      if (filters.dateTo) params.set('dateTo', filters.dateTo);
      if (filters.order) params.set('order', filters.order);

      const queryString = params.toString();
      const path = queryString ? `/admin/api/usage?${queryString}` : '/admin/api/usage';
      return requestJson(path, { signal });
    },

    getUsageSummary: (filters, signal) => requestJson(withDateRange('/admin/api/usage/summary', filters), { signal }),
    getCostEstimate: (filters, signal) => requestJson(withDateRange('/admin/api/cost-estimate', filters), { signal }),

    exportKeys: () => requestJson('/admin/api/keys/export'),
    importKeys: (payload) => requestJson('/admin/api/keys/import', { method: 'POST', body: JSON.stringify(payload) })
  };
}

function withDateRange(path: string, { dateFrom, dateTo }: { dateFrom?: string; dateTo?: string } = {}): string {
  const params = new URLSearchParams();
  if (dateFrom) params.set('dateFrom', dateFrom);
  if (dateTo) params.set('dateTo', dateTo);
  return params.size ? `${path}?${params}` : path;
}
