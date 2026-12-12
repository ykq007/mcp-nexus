import http from 'node:http';

import { createBridgeApp } from './app.js';

const HOST = process.env.HOST ?? '127.0.0.1';
const PORT = Number(process.env.PORT ?? '8787');
const app = createBridgeApp({ host: HOST });

const server = http.createServer(app);
server.listen(PORT, HOST, () => {
  // eslint-disable-next-line no-console
  console.log(`bridge-server listening on http://${HOST}:${PORT}`);
});

function shutdown() {
  process.off('SIGINT', shutdown);
  process.off('SIGTERM', shutdown);
  server.close();
  server.closeIdleConnections?.();
  void app.closeBridge().catch(() => {
    console.error('Bridge shutdown failed');
    process.exitCode = 1;
  });
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
