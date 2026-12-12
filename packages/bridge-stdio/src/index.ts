import { parseStdioCliArgs } from './args.js';
import { startLocalServer } from './server.js';

async function main(): Promise<void> {
  const parsed = await parseStdioCliArgs(process.argv.slice(2));
  if (!parsed.ok) {
    console.error(parsed.error);
    process.exitCode = parsed.exitCode;
    return;
  }

  const { close } = await startLocalServer(parsed.value);
  const shutdown = () => { void close(); };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  console.error('Tavily bridge stdio server running on stdio');
}

main().catch(() => {
  console.error('Unable to start local MCP server. Check the client token, database and encryption key.');
  process.exitCode = 1;
});
