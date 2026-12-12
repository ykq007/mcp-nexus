import { DurableObject } from 'cloudflare:workers';

import type { Env } from '../env.js';

/**
 * The Worker routes authenticated GET /mcp/sse here. JSON-RPC stays at
 * POST /mcp so there is only one source of scope, settings and quota policy.
 */
export class McpSession extends DurableObject<Env> {
  async fetch(request: Request): Promise<Response> {
    if (request.method !== 'GET' || new URL(request.url).pathname !== '/sse') {
      return new Response('Method not allowed', { status: 405 });
    }

    // An idle event stream needs no retained writer or outstanding write
    // promise. The consumer can cancel the stream on disconnect.
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"type":"connection","status":"connected"}\n\n'));
      },
    });
    return new Response(stream, {
      headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive' },
    });
  }
}
