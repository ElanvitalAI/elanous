// CLI agents inside a local or remote ELS tab report to that tab's owning server.
import { globalAgentRegistry } from '../agent/registry.js';
import { debug } from '../debug/log.js';
import { wireElsChildProducer } from './child-producer.js';

let binding: { key: string; dispose(): void } | undefined;

/** Tool catalogs are rebuilt for turns and nested agents; install only one process listener. */
export function ensureCliChildProducer(env: Readonly<Record<string, string | undefined>> = process.env): void {
  const ws = env.ELANOUS_ELS_WS?.trim();
  const socketPath = env.ELANOUS_ELS_SOCKET?.trim();
  const key = ws && socketPath ? JSON.stringify([ws, socketPath]) : undefined;
  if (binding?.key === key) return;
  binding?.dispose();
  binding = undefined;
  // Never guess a local server when the remote tab's inherited context is incomplete.
  if (!key || !ws || !socketPath) return;
  binding = { key, ...wireElsChildProducer({ registry: globalAgentRegistry, ws, socketPath, cwd: process.cwd() }) };
  debug.log('agent.els', 'child-producer-bound', { ws, socketPath });
}
