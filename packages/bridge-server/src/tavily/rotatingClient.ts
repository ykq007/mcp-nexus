import { setTimeout as sleep } from 'node:timers/promises';
import type { PrismaClient } from '@mcp-nexus/db';
import { requestContext } from '../context.js';
import {
  cleanTavilySearchParams, createTavilyHttpClient, isTavilyHttpError, type TavilyClient,
  type TavilyResearchParams, type TavilyResearchResponse
} from '@mcp-nexus/core';
import { TavilyKeyPool } from './keyPool.js';
import { logTavilyToolUsage } from './usageLog.js';
import type { OperationType, OperationParams } from './creditCosts.js';

export class RotatingTavilyClient implements TavilyClient {
  private readonly pool: TavilyKeyPool;
  private readonly prisma: PrismaClient;
  private readonly maxRetries: number;
  private readonly fixedCooldownMs: number;
  private readonly signal?: AbortSignal;

  constructor(opts: { pool: TavilyKeyPool; prisma: PrismaClient; maxRetries: number; fixedCooldownMs: number; signal?: AbortSignal }) {
    this.pool = opts.pool;
    this.prisma = opts.prisma;
    this.maxRetries = Number.isSafeInteger(opts.maxRetries) && opts.maxRetries >= 0 ? opts.maxRetries : 2;
    this.signal = opts.signal;
    this.fixedCooldownMs = opts.fixedCooldownMs;
  }

  async search(params: Record<string, unknown>, opts: { defaults: Record<string, unknown> }) {
    const cleaned = cleanTavilySearchParams(params, opts.defaults);
    const query = typeof cleaned.query === 'string' ? cleaned.query : undefined;
    const argsSummary = {
      search_depth: cleaned.search_depth,
      topic: cleaned.topic,
      time_range: cleaned.time_range,
      start_date: cleaned.start_date,
      end_date: cleaned.end_date,
      max_results: cleaned.max_results,
      include_domains_count: Array.isArray(cleaned.include_domains) ? cleaned.include_domains.length : 0,
      exclude_domains_count: Array.isArray(cleaned.exclude_domains) ? cleaned.exclude_domains.length : 0,
      country: cleaned.country
    };
    const depth = cleaned.search_depth;
    const search_depth = depth === 'basic' || depth === 'fast' || depth === 'ultra-fast' || depth === 'advanced' ? depth : undefined;
    return await this.withRotation('tavily_search', 'search', { search_depth }, { query, argsSummary }, (client) => client.search(cleaned));
  }

  async extract(params: Record<string, unknown>) {
    const urls = Array.isArray(params.urls) ? params.urls.filter((url): url is string => typeof url === 'string') : [];
    const argsSummary = { urls_count: urls.length, extract_depth: params.extract_depth, format: params.format };
    const extract_depth = params.extract_depth === 'advanced' ? 'advanced' : 'basic';
    return await this.withRotation('tavily_extract', 'extract', { extract_depth, urls }, { argsSummary }, (client) => client.extract(params));
  }

  async crawl(params: Record<string, unknown>) {
    const url = typeof params.url === 'string' ? params.url : undefined;
    const max_depth = typeof params.max_depth === 'number' ? params.max_depth : undefined;
    const limit = typeof params.limit === 'number' ? params.limit : undefined;
    const argsSummary = { url, max_depth, limit };
    const extract_depth = params.extract_depth === 'advanced' ? 'advanced' : 'basic';
    return await this.withRotation('tavily_crawl', 'crawl', { extract_depth, limit, max_depth }, { argsSummary }, (client) => client.crawl(params));
  }

  async map(params: Record<string, unknown>) {
    const url = typeof params.url === 'string' ? params.url : undefined;
    const max_depth = typeof params.max_depth === 'number' ? params.max_depth : undefined;
    const limit = typeof params.limit === 'number' ? params.limit : undefined;
    const argsSummary = { url, max_depth, limit };
    return await this.withRotation('tavily_map', 'map', { limit, max_depth }, { argsSummary }, (client) => client.map(params));
  }

  async research(params: TavilyResearchParams): Promise<TavilyResearchResponse> {
    const INITIAL_POLL_INTERVAL = 2000;
    const MAX_POLL_INTERVAL = 10000;
    const POLL_BACKOFF_FACTOR = 1.5;
    const MAX_PRO_MODEL_POLL_DURATION = 900000;
    const MAX_MINI_MODEL_POLL_DURATION = 300000;

    const maxPollDuration = params.model === 'mini' ? MAX_MINI_MODEL_POLL_DURATION : MAX_PRO_MODEL_POLL_DURATION;

    // Start phase can rotate keys if it fails before request_id is issued.
    let attempt = 0;
    while (attempt <= this.maxRetries) {
      attempt += 1;
      const key = await this.pool.selectEligibleKey('research', { model: params.model });
      if (!key) return { error: 'No request_id returned from research endpoint' };

      const client = createTavilyHttpClient(key.apiKey);
      let acceptedId: string | undefined;
      try {
        const startedAt = Date.now();
        const start = await client.researchStart({ input: params.input, model: params.model || 'auto' });
        const requestId = start.request_id;
        if (!requestId) return { error: 'No request_id returned from research endpoint' };
        acceptedId = requestId;

        // Persist job->key binding for audit/debug (and future resumability).
        const ctx = requestContext.getStore();
        if (ctx) {
          await this.prisma.researchJob.create({
            data: {
              clientTokenId: ctx.clientTokenId,
              upstreamKeyId: key.id,
              upstreamJobId: requestId,
              status: 'running'
            }
          });
        }

        let pollInterval = INITIAL_POLL_INTERVAL;
        const deadline = startedAt + maxPollDuration;

        while (Date.now() < deadline) {
          await sleep(Math.min(pollInterval, deadline - Date.now()), undefined, { signal: this.signal });
          if (Date.now() >= deadline) break;
          const poll = await client.researchPoll(requestId);
          const status = poll?.status;
          if (status === 'completed') {
            const content = poll?.content;
            await this.prisma.researchJob.update({
              where: { upstreamJobId: requestId },
              data: { status: 'completed' }
            });
            void logTavilyToolUsage(this.prisma, {
              toolName: 'tavily_research',
              upstreamKeyId: key.id,
              outcome: 'success',
              latencyMs: Date.now() - startedAt,
              query: params.input,
              argsSummary: { model: params.model || 'auto' }
            }).catch(() => {});
            return { content: content || '' };
          }
          if (status === 'failed') {
            await this.prisma.researchJob.update({
              where: { upstreamJobId: requestId },
              data: { status: 'failed' }
            });
            void logTavilyToolUsage(this.prisma, {
              toolName: 'tavily_research',
              upstreamKeyId: key.id,
              outcome: 'error',
              latencyMs: Date.now() - startedAt,
              query: params.input,
              argsSummary: { model: params.model || 'auto' },
              errorMessage: 'Research task failed'
            }).catch(() => {});
            return { error: 'Research task failed' };
          }
          pollInterval = Math.min(pollInterval * POLL_BACKOFF_FACTOR, MAX_POLL_INTERVAL);
        }

        await this.prisma.researchJob.update({
          where: { upstreamJobId: requestId },
          data: { status: 'timed_out' }
        });
        void logTavilyToolUsage(this.prisma, {
          toolName: 'tavily_research',
          upstreamKeyId: key.id,
          outcome: 'error',
          latencyMs: Date.now() - startedAt,
          query: params.input,
          argsSummary: { model: params.model || 'auto' },
          errorMessage: 'Research task timed out'
        }).catch(() => {});
        return { error: 'Research task timed out' };
      } catch (err) {
        // A successful POST may be billable. Never start a second job because a
        // subsequent poll or a local persistence call failed.
        if (acceptedId) {
          if (this.signal?.aborted) throw err;
          await this.prisma.researchJob.updateMany({
            where: { upstreamJobId: acceptedId, upstreamKeyId: key.id, status: 'running' },
            data: { status: 'failed' }
          }).catch(() => {});
          const missing = isTavilyHttpError(err) && err.status === 404;
          void logTavilyToolUsage(this.prisma, {
            toolName: 'tavily_research', upstreamKeyId: key.id, outcome: 'error', query: params.input,
            argsSummary: { model: params.model || 'auto' },
            errorMessage: missing ? 'Research task not found' : 'Research polling failed'
          }).catch(() => {});
          if (missing) return { error: 'Research task not found' };
          throw err;
        }
        if (err instanceof Error && err.message === 'Invalid API key') {
          await this.pool.markInvalid(key.id);
          continue;
        }
        if (err instanceof Error && err.message === 'Usage limit exceeded') {
          await this.pool.markCooldown(key.id, new Date(Date.now() + this.fixedCooldownMs));
          continue;
        }
        void logTavilyToolUsage(this.prisma, {
          toolName: 'tavily_research',
          upstreamKeyId: key.id,
          outcome: 'error',
          query: params.input,
          argsSummary: { model: params.model || 'auto' },
          errorMessage: err instanceof Error ? err.message : String(err)
        }).catch(() => {});
        throw err;
      }
    }

    return { error: 'No request_id returned from research endpoint' };
  }

  private async withRotation<T>(
    toolName: string,
    operation: OperationType,
    operationParams: OperationParams,
    meta: { query?: string; argsSummary?: Record<string, unknown> },
    fn: (client: ReturnType<typeof createTavilyHttpClient>) => Promise<T>
  ): Promise<T> {
    let attempt = 0;
    while (attempt <= this.maxRetries) {
      attempt += 1;
      const key = await this.pool.selectEligibleKey(operation, operationParams);
      if (!key) {
        void logTavilyToolUsage(this.prisma, {
          toolName,
          upstreamKeyId: null,
          outcome: 'error',
          query: meta.query,
          argsSummary: { ...(meta.argsSummary ?? {}), attempts: attempt },
          errorMessage: 'Usage limit exceeded'
        }).catch(() => {});
        throw new Error('Usage limit exceeded');
      }
      const client = createTavilyHttpClient(key.apiKey);
      try {
        const startedAt = Date.now();
        const result = await fn(client);
        void logTavilyToolUsage(this.prisma, {
          toolName,
          upstreamKeyId: key.id,
          outcome: 'success',
          latencyMs: Date.now() - startedAt,
          query: meta.query,
          argsSummary: { ...(meta.argsSummary ?? {}), attempts: attempt }
        }).catch(() => {});
        return result;
      } catch (err) {
        if (err instanceof Error && err.message === 'Invalid API key') {
          await this.pool.markInvalid(key.id);
          continue;
        }
        if (err instanceof Error && err.message === 'Usage limit exceeded') {
          await this.pool.markCooldown(key.id, new Date(Date.now() + this.fixedCooldownMs));
          continue;
        }
        void logTavilyToolUsage(this.prisma, {
          toolName,
          upstreamKeyId: key.id,
          outcome: 'error',
          query: meta.query,
          argsSummary: { ...(meta.argsSummary ?? {}), attempts: attempt },
          errorMessage: err instanceof Error ? err.message : String(err)
        }).catch(() => {});
        throw err;
      }
    }
    throw new Error('Usage limit exceeded');
  }
}
