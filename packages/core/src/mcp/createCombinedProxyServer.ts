import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { createProxyServer, type ProxyOptions } from './proxyServer.js';
import type { BraveOptions } from './braveSearch.js';

export type { BraveOverflowMode, SearchSourceModeProvider } from './braveSearch.js';

export function createCombinedProxyServer(options: ProxyOptions & BraveOptions): Server {
  return createProxyServer(options, 'combined');
}
