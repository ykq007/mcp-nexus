import { isCredentialField } from '../providerHttp.js';
import type { TavilySearchParams } from './types.js';

// Keep the defaults and explicit arguments immutable; usage logs and credit
// estimates must describe the same request that is sent to the upstream.
export function cleanTavilySearchParams(params: TavilySearchParams, defaults: Record<string, unknown>): TavilySearchParams {
  const merged = { ...defaults, ...params };
  const hasDate = Boolean(merged.start_date || merged.end_date);
  return Object.fromEntries(Object.entries(merged).filter(([key, value]) => {
    if (isCredentialField(key)) return false;
    if (key === 'time_range' && hasDate) return false;
    if ((key === 'include_domains' || key === 'exclude_domains') && !Array.isArray(value)) return false;
    return value != null && value !== '' && !(Array.isArray(value) && value.length === 0);
  }));
}
