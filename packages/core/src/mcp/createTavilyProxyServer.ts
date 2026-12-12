import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { createProxyServer, type ProxyOptions } from './proxyServer.js';

export function createTavilyProxyServer(options: ProxyOptions): Server {
  return createProxyServer(options, 'tavily');
}
