/** An explicit disposable universe. No operational inbox, host catalog or pool is accepted. */
import { Database } from 'bun:sqlite';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsgStore } from '../msg/msg-store.js';
import { OnboardSimulation, type SimulatedHost } from './onboard-simulation.js';
import { runNode } from './res-nodes.js';

export function runIsolatedOnboardMail(message: string, hosts: Record<string, SimulatedHost>) {
  // The directory is created here rather than accepted from the caller: a live path cannot be targeted.
  const root = mkdtempSync(join(tmpdir(), 'guardian-onboard-universe-'));
  const mailPath = join(root, 'mail.db');
  const statePath = join(root, 'registries.db');
  const mail = new MsgStore(mailPath);
  const state = new Database(statePath, { create: true });
  try {
    state.exec('CREATE TABLE ledger(host TEXT PRIMARY KEY, detection TEXT NOT NULL); CREATE TABLE els(host TEXT PRIMARY KEY); CREATE TABLE pregate_pool(host TEXT PRIMARY KEY)');
    const request = mail.post({ from: 'RES', to: 'GUARDIAN', body: message, kind: 'request', intent: 'request' });
    const pending = mail.list('GUARDIAN').find(m => m.id === request.id);
    if (!pending) throw new Error('isolated mail not delivered');
    const sim = new OnboardSimulation(hosts);
    const result = runNode('onboard-simulate', { nodeInput: { message: pending.body } }, { onboardSimulation: sim });
    if (result.outcome === 'registered') {
      const host = String(result.host);
      const detection = sim.registered(host);
      if (!detection) throw new Error('missing simulated detection');
      state.transaction(() => {
        state.query('INSERT INTO ledger VALUES (?, ?)').run(host, JSON.stringify(detection));
        state.query('INSERT INTO els VALUES (?)').run(host);
        state.query('INSERT INTO pregate_pool VALUES (?)').run(host);
      })();
    }
    const reply = mail.post({ from: 'GUARDIAN', to: 'RES', body: JSON.stringify(result), kind: 'receipt', intent: 'info', replyTo: request.id });
    mail.ack('GUARDIAN', request.id);
    return { root, mailPath, statePath, requestId: request.id, replyId: reply.id, result };
  } finally { state.close(); mail.close(); }
}
