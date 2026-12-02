import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { MsgStore } from '../msg/msg-store.js';
import { runIsolatedOnboardMail } from './onboard-mail-isolated.js';
import type { SimulatedHost } from './onboard-simulation.js';

const host: SimulatedHost = { detection: { os: 'linux', cpus: 16, ramBytes: 42_000_000_000, container: 'docker', wsl: true, windowsPeer: 'lan-windows' }, sanitizePass: true, pregatePass: true, podPass: true };
test('real isolated mail reaches node and persists receipt and all three registries', () => {
  const result = runIsolatedOnboardMail('res:onboard:lan-x', { 'lan-x': host });
  expect(result.result.outcome).toBe('registered');
  const db = new Database(result.statePath, { readonly: true });
  for (const table of ['ledger', 'els', 'pregate_pool']) expect(db.query(`SELECT host FROM ${table}`).all()).toEqual([{ host: 'lan-x' }]);
  db.close();
  const mail = new MsgStore(result.mailPath);
  const reply = mail.list('RES').find(m => m.id === result.replyId);
  expect(JSON.parse(reply!.body)).toMatchObject({ outcome: 'registered', host: 'lan-x', receipt: { simulated: true } });
  mail.close();
});
test('failed gate sends incident and persists no membership', () => {
  const result = runIsolatedOnboardMail('res:onboard:lan-x', { 'lan-x': { ...host, pregatePass: false } });
  expect(result.result.outcome).toBe('incident');
  const db = new Database(result.statePath, { readonly: true });
  for (const table of ['ledger', 'els', 'pregate_pool']) expect(db.query(`SELECT host FROM ${table}`).all()).toEqual([]);
  db.close();
});
