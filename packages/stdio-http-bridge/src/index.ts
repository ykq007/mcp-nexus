#!/usr/bin/env node
import process from 'node:process';

import { parseBridgeCliArgs } from './args.js';
import { startStdioHttpBridge } from './bridge.js';

const parsed = parseBridgeCliArgs(process.argv.slice(2));
if (!parsed.ok) {
  // usage() returns a multi-line help string; treat it like stderr output.
  console.error(parsed.error);
  process.exitCode = parsed.exitCode;
} else {
  const { mcpUrl, token, defaultParametersJson } = parsed.value;
  startStdioHttpBridge({ mcpUrl, token, defaultParametersJson })
    .then(({ close }) => {
      const shutdown = () => { void close(); };
      process.once('SIGINT', shutdown);
      process.once('SIGTERM', shutdown);
      // Endpoint query strings and HTTP error bodies can contain credentials.
      console.error('Tavily stdio→http bridge running');
    })
    .catch(() => {
      console.error('Unable to start MCP bridge. Check the endpoint, access token and connectivity.');
      process.exitCode = 1;
    });
}
