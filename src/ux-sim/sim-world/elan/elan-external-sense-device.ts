import { EventEmitter } from 'node:events';
import type { ChildProcessLike } from '../../../mcp/client.js';

/** An MCP peer that records protocol requests but delivers every requested test event. */
export class ExternalSenseDevice extends EventEmitter implements ChildProcessLike {
  readonly stdout = new EventEmitter();
  readonly stderr = new EventEmitter();
  readonly requests: string[] = [];
  readonly stdin = {
    write: (chunk: string): boolean => {
      for (const line of chunk.split('\n').filter(Boolean)) {
        const msg = JSON.parse(line) as { id?: number; method: string };
        this.requests.push(msg.method);
        if (typeof msg.id === 'number') {
          this.send({ jsonrpc: '2.0', id: msg.id, result: msg.method === 'initialize'
            ? { protocolVersion: '2025-11-25', capabilities: { resources: { subscribe: true } }, serverInfo: { name: 'fake-feed', version: '1.0' } }
            : {} });
        }
      }
      return true;
    },
  };
  send(message: Record<string, unknown>): void {
    this.stdout.emit('data', Buffer.from(`${JSON.stringify(message)}\n`));
  }
  kill(): boolean {
    queueMicrotask(() => this.emit('exit', 0, null));
    return true;
  }
}
