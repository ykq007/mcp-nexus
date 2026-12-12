import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import type { Readable, Writable } from 'node:stream';
import { RemoteSession } from './remote.js';

type StartBridgeOptions = {
  mcpUrl: string;
  token: string;
  defaultParametersJson?: string;
  stdin?: Readable;
  stdout?: Writable;
};

export async function startStdioHttpBridge({
  mcpUrl, token, defaultParametersJson, stdin = process.stdin, stdout
}: StartBridgeOptions): Promise<{ close: () => Promise<void> }> {
  const remote = new RemoteSession(new URL(mcpUrl), {
    Authorization: 'Bearer ' + token,
    ...(defaultParametersJson ? { default_parameters: defaultParametersJson } : {})
  });
  const server = new Server(
    { name: 'tavily-mcp', version: '0.2.16' }, { capabilities: { tools: {} } }
  );

  server.setRequestHandler(ListToolsRequestSchema, request =>
    remote.run(client => client.listTools(request.params)));
  server.setRequestHandler(CallToolRequestSchema, request =>
    remote.run(client => client.callTool({ name: request.params.name, arguments: request.params.arguments })));

  let closing: Promise<void> | undefined;
  function close(): Promise<void> {
    stdin.off('end', close);
    stdin.off('close', close);
    stdin.off('error', close);
    return closing ??= Promise.allSettled([server.close(), remote.close()]).then(() => {});
  }

  stdin.once('end', close);
  stdin.once('close', close);
  stdin.once('error', close);
  try {
    if (stdin.destroyed || stdin.readableEnded) throw new Error('Input is closed');
    await remote.start();
    if (closing) throw new Error('Input is closed');
    await server.connect(new StdioServerTransport(stdin, stdout));
    return { close };
  } catch (error) {
    await close();
    throw error;
  }
}
