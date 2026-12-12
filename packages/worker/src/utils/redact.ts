/**
 * Redact sensitive query parameters that may contain secrets.
 *
 * This is primarily used to prevent accidental leakage when query-token auth
 * is enabled (e.g. `?tavilyApiKey=<client_token>`).
 */

const REDACTED = 'REDACTED';

export function redactSensitiveQueryParams(input: string): string {
  return input.replace(/([?&])([^&=\s]+)=([^&\s]*)/g, (pair, delimiter, name) => {
    let key: string;
    try {
      key = decodeURIComponent(name).toLowerCase();
    } catch {
      // Do not log unparseable parameters.
      return `${delimiter}${name}=${REDACTED}`;
    }
    return key === 'token' || key === 'tavilyapikey' ? `${delimiter}${name}=${REDACTED}` : pair;
  });
}

