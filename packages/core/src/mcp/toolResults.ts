import { ErrorCode, McpError, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';

export function textResult(text: string): CallToolResult {
  return { content: [{ type: 'text', text }] };
}

export function toolError(text: string): CallToolResult {
  return { ...textResult(text), isError: true };
}

export function requiredText(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new McpError(ErrorCode.InvalidParams, `${field} must be a non-empty string.`);
  }
  return value;
}
