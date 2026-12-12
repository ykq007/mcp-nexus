import { randomUUID } from 'node:crypto';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';

type Session = {
  clientTokenId: string;
  transport: StreamableHTTPServerTransport;
  idle: NodeJS.Timeout;
};

// Share a transport only with its authenticated owner. Clients that disappear
// without DELETE must not keep a server and pending SSE stream alive forever.
export class SessionRegistry {
  private readonly sessions = new Map<string, Session>();
  private closing = false;

  constructor(private readonly idleMs = 30 * 60_000) {}

  get(sessionId: string, clientTokenId: string): StreamableHTTPServerTransport | undefined {
    const session = this.sessions.get(sessionId);
    if (!session || session.clientTokenId !== clientTokenId) return;
    session.idle.refresh();
    return session.transport;
  }

  create(clientTokenId: string): StreamableHTTPServerTransport {
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: randomUUID,
      onsessioninitialized: (sessionId) => {
        if (this.closing) throw new Error('Server is closing');
        const idle = setTimeout(() => {
          this.sessions.delete(sessionId);
          void transport.close().catch(() => {});
        }, this.idleMs).unref();
        this.sessions.set(sessionId, { clientTokenId, transport, idle });
      }
    });
    // Install before Server.connect: the SDK wraps this callback with its own cleanup.
    transport.onclose = () => {
      const id = transport.sessionId;
      if (!id) return;
      const entry = this.sessions.get(id);
      if (entry?.transport === transport) {
        clearTimeout(entry.idle);
        this.sessions.delete(id);
      }
    };
    return transport;
  }

  async close(): Promise<void> {
    this.closing = true;
    const active = [...this.sessions.values()];
    this.sessions.clear();
    await Promise.allSettled(active.map(({ idle, transport }) => {
      clearTimeout(idle);
      return transport.close();
    }));
  }
}
