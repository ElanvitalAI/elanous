// Separate process: substitute only the failed liaison loader, then restore it for the real retry.
import { mock } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as liaison from '../../../kit/liaison/index.js';

const original = liaison.loadLiaisonMap;
let unavailable = true;
mock.module('../../../kit/liaison/index.js', () => ({ ...liaison, loadLiaisonMap: () => unavailable ? null : original() }));
const { runAudit, readAudits } = await import('../../../kit/landing-audit/live.js');
const { cardAssignments } = await import('../../../kit/immune/card-ownerless.js');
const root = process.argv[2]!;
const now = Date.parse('2026-12-21T12:00:00Z');
const card = { at: new Date(now).toISOString(), event: 'card', pr: 33, head: 'a'.repeat(40), cls: 'held', body: 'retry', to: [] };
const failures: string[] = [];
const check = (name: string, expected: unknown, observed: unknown) => { if (expected !== observed) failures.push(`${name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`); };
for (const [name, cards] of [['map-empty', []], ['map-failed', [card]]] as const) {
  const state = join(root, name); mkdirSync(join(state, 'land-graph'), { recursive: true });
  writeFileSync(join(state, 'land-graph', 'ledger.jsonl'), cards.map(c => JSON.stringify(c)).join('\n') + '\n');
  let deliveries = 0;
  const tick = () => runAudit({ stateRoot: state, nowMs: now, branchOf: () => null, run: argv => { if (argv.includes('--config-dir')) deliveries++; return { rc: 0, out: 'ok' }; } });
  unavailable = true;
  try { tick(); check(`${name} audit`, 1, readAudits(state).length); check(`${name} pending`, 0, cardAssignments(state).length); }
  catch (e) { failures.push(`${name}: expected audit to complete, observed ${String(e)}`); }
  if (cards.length) { unavailable = false; try { tick(); check(`${name} retry delivery`, 1, deliveries); check(`${name} retry assignment`, 1, cardAssignments(state).length); } catch (e) { failures.push(`${name} retry: expected success, observed ${String(e)}`); } }
}
console.log(JSON.stringify(failures));
