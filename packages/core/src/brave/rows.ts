import { isRecord } from '../providerHttp.js';
import type { TavilySearchResponse } from '../tavily/types.js';
import type { BraveWebSearchResult } from './types.js';

function rows(source: unknown): unknown[] | undefined {
  return isRecord(source) && Array.isArray(source.results) ? source.results : undefined;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

// Use one decoder for both a single-provider result and the combined merge.
// Local responses can also use the web envelope on plans without local results.
export function braveRows(response: unknown, local: boolean): BraveWebSearchResult[] {
  if (!isRecord(response)) return [];
  const data = (local ? rows(response.local) : undefined) ?? rows(response) ?? rows(response.web) ?? [];
  return data.filter(isRecord).map(row => ({
    title: text(row.title ?? (local ? row.name : undefined)),
    url: text(row.url ?? (local ? row.website : undefined)),
    description: text(row.description ?? row.snippet ?? row.content) || undefined
  })).filter(row => row.title || row.url);
}

export function tavilyRows(response: TavilySearchResponse): BraveWebSearchResult[] {
  return (response.results ?? []).map(row => ({
    title: text(row.title),
    url: text(row.url),
    description: text(row.content) || undefined
  }));
}
