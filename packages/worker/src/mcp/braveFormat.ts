import type { SearchResult } from './combinedMerge.js';
import { isObject, isNonBlank } from '../utils/validation.js';

function resultsOf(group: unknown): unknown {
  return isObject(group) ? group.results : undefined;
}

// Brave local responses vary by subscription. Keep the existing shapes and
// the web fallback, and accept the provider's locations.results envelope.
export function formatResults(
  data: Record<string, unknown>,
  source: 'brave_web_search' | 'brave_local_search' | 'tavily_search',
): SearchResult[] {
  const rows = source === 'brave_local_search'
    ? resultsOf(data.local) ?? resultsOf(data.locations) ?? data.results ?? resultsOf(data.web)
    : source === 'brave_web_search' ? resultsOf(data.web) ?? data.results : data.results;
  if (!Array.isArray(rows)) return [];
  return rows.filter(isObject).flatMap(row => {
    const url = row.url ?? row.website;
    if (!isNonBlank(url)) return [];
    const title = row.title ?? row.name;
    const description = source === 'tavily_search' ? row.content : row.description ?? row.snippet;
    return [{ url, title: typeof title === 'string' ? title : '', description: isNonBlank(description) ? description : undefined }];
  });
}
