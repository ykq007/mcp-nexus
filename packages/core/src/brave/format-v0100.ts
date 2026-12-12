import type { TavilySearchResponse } from '../tavily/types.js';
import { braveRows, tavilyRows } from './rows.js';

export function formatBraveWebResultsV0100(response: unknown): string {
  return JSON.stringify(braveRows(response, false), null, 2);
}

export function formatBraveLocalResultsV0100(response: unknown): string {
  return JSON.stringify(braveRows(response, true), null, 2);
}

export function formatBraveWebResultsFromTavilyV0100(response: TavilySearchResponse): string {
  return JSON.stringify(tavilyRows(response), null, 2);
}
