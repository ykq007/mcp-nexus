import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

// Only retry an explicit session rejection from the HTTP endpoint. A tool error
// or ambiguous network failure must never cause a second tool invocation.
function invalidSession(error: unknown): boolean {
  return error instanceof StreamableHTTPError && (error.code === 400 || error.code === 404)
    && /no valid session id|invalid or missing session id|session (?:id )?not found/i.test(error.message);
}

function connect(url: URL, headers: Record<string, string>) {
  const transport = new StreamableHTTPClientTransport(url, { requestInit: { headers } });
  const client = new Client({ name: 'mcp-nexus-stdio-http-bridge', version: '0.0.0' }, { capabilities: {} });
  return { client, transport, ready: client.connect(transport), pending: 0 };
}

type Connection = ReturnType<typeof connect>;

export class RemoteSession {
  private current?: Connection;
  private readonly active = new Set<Connection>();
  private closed = false;

  constructor(private readonly url: URL, private readonly headers: Record<string, string>) {}

  private async acquire(): Promise<Connection> {
    if (this.closed) throw new Error('Bridge is closed');
    // Publish the promise before awaiting it: concurrent callers share one handshake.
    const conn = this.current ??= connect(this.url, this.headers);
    this.active.add(conn);
    try {
      await conn.ready;
    } catch (error) {
      if (this.current === conn) this.current = undefined;
      await this.dispose(conn);
      throw error;
    }
    if (this.closed) throw new Error('Bridge is closed');
    return conn;
  }

  async start(): Promise<void> {
    await this.acquire();
  }

  async run<T>(operation: (client: Client) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const conn = await this.acquire();
      conn.pending++;
      try {
        return await operation(conn.client);
      } catch (error) {
        if (!invalidSession(error) || this.closed) throw error;
        if (this.current === conn) this.current = undefined;
        if (attempt > 0) throw error;
      } finally {
        // Do not abort an unrelated in-flight call when one client gets a stale session.
        if (--conn.pending === 0 && this.current !== conn) await this.dispose(conn);
      }
    }
  }

  private async dispose(conn: Connection, terminate = false): Promise<void> {
    if (!this.active.delete(conn)) return;
    if (terminate && conn.transport.sessionId) {
      // An old or unreachable server must not stall shutdown on DELETE.
      let timeout: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          conn.transport.terminateSession(),
          new Promise<void>(resolve => { timeout = setTimeout(resolve, 1000); })
        ]);
      } catch {
        // Session already gone, or endpoint does not support termination.
      } finally {
        clearTimeout(timeout);
      }
    }
    await conn.client.close().catch(() => {});
  }

  async close(): Promise<void> {
    this.closed = true;
    await Promise.all([...this.active].map(conn => this.dispose(conn, conn === this.current)));
    this.current = undefined;
  }
}
