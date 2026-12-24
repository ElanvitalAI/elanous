// RAIL-INTERRUPTION-LEDGER — the real settlement over the real ledger formats. Replays the 12-22 05:15Z install (train 2.2 s, nothing cut).
import assert from 'node:assert/strict';
import { Database } from 'bun:sqlite';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { railLedgerView } from '../../../cli/rail-ledger-cli.js';
import { settleInterruptions } from '../../../kit/stage-ledger/rail-interruption.js';
import { closeRequest, loadRailPolicy, openRequest } from '../../../kit/stage-ledger/rail.js';
import type { SimWorldScenario } from '../types.js';

type Edge = 'clean' | 'cut' | 'unmeasured' | 'unchecked';
const sha = 'b01430d1af775335788ec83a1a3e95fe0ae7a21b';
const at = (min: number) => new Date(Date.parse('2026-12-22T05:15:00Z') + min * 60_000);

export async function interruptionScene(root: string, edge: Edge) {
  const incidents: string[] = [];
  const io = { stateRoot: root, policy: loadRailPolicy().policy!, host: 'sim-hq', incident: (i: { owner: string }) => { incidents.push(i.owner); } };
  const lines = (path: string, rows: object[]) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), rows.map(r => JSON.stringify(r)).join('\n') + '\n'); };
  const db = (path: string, sql: string) => { mkdirSync(dirname(join(root, path)), { recursive: true }); const d = new Database(join(root, path), { create: true }); d.exec(sql); d.close(); };
  if (edge !== 'unmeasured') {
    lines('loop-agents/fleet-conductor/events.jsonl', [-60, -47, -35, -21, -8, ...(edge === 'cut' ? [40, 49] : [7, 16, 28, 41])].map(m => ({ kind: 'place-tick', ts: at(m).toISOString(), reason: 'placed' })));
    lines('land-graph/train.jsonl', [
      { event: 'train.upgrade-checks', at: at(17), checks: ['one', 'two'] }, { event: 'train.upgrade-handoff', at: at(17), gapSec: 2.248, to: `0.4.25-dev.0@${sha.slice(0, 12)}` },
      ...(edge === 'unchecked' ? [{ event: 'train.upgrade-handoff', at: at(75), gapSec: 1, to: `0.4.25-dev.0@${'c'.repeat(12)}` }] : []),
      { event: 'train.check-ended', at: at(18), check: 'one' }, ...(edge === 'cut' ? [] : [{ event: 'train.check-ended', at: at(18), check: 'two' }]),
      { event: 'train.upgrade-restart', at: at(19) }]);
    db('graph-trigger-registry.db', `CREATE TABLE graph_trigger_launches(status TEXT, ended_at TEXT);
      INSERT INTO graph_trigger_launches VALUES ('lost','${at(-90).toISOString()}'), ('failed','${at(5).toISOString()}')${edge === 'cut' ? `, ('lost','${at(5).toISOString()}')` : ''};`);
    db('pty/manifest.db', `CREATE TABLE pty_manifest(kind TEXT, turn_state TEXT, abort_requested_at INTEGER, closed_at INTEGER);
      INSERT INTO pty_manifest VALUES ('tui','idle',NULL,${+at(5)}), ('tui','busy',NULL,${edge === 'cut' ? +at(5) : 0});`);
  }
  const request = { kind: 'rail', door: 'rail run', actor: { actor: 'FLEET-LEAD', basis: 'sim' }, target: sha };
  // What `land rail-watch` leaves: the builds it measured. On 12-22 its last measurement was 13 hours older than the install.
  lines('land-graph/rail-watch.json', [edge === 'unchecked' ? { sha: 'a'.repeat(40), at: at(-780) } : { sha, at: at(20), seen: [sha] }]);
  const open = openRequest(io, request, at(0)); assert(open.ok);
  const own = openRequest(io, { ...request, kind: 'install', door: 'self-update --dev' }, at(2)); assert(own.ok);
  closeRequest(io, { id: own.id, kind: 'install', door: 'self-update --dev', actor: 'FLEET-LEAD' }, { rc: 0, target: sha }, at(4));
  closeRequest(io, { id: open.id, kind: 'rail', door: 'rail run', actor: 'FLEET-LEAD' }, { rc: 0, target: sha }, at(6));
  const refused = openRequest(io, request, at(1)); assert(refused.ok);
  closeRequest(io, { id: refused.id, kind: 'rail', door: 'rail run', actor: 'FLEET-LEAD' }, { rc: 78, outcome: 'refused' }, at(1));
  assert.deepEqual(await settleInterruptions(io, at(20)), []);        // the train has not changed over yet
  const [row, ...rest] = await settleInterruptions(io, at(40));       // a refused request installed nothing: one row
  assert.deepEqual([rest.length, row!.sha], [0, sha.slice(0, 12)]);
  assert.deepEqual(await settleInterruptions(io, at(50)), []);        // written once
  const got = [row!.placementStoppedMin, row!.trainStoppedSec, row!.runsCut, row!.handTurnsCut, row!.checksCut];
  assert.equal(row!.checked, edge !== 'unchecked');
  assert.deepEqual(got, edge === 'clean' || edge === 'unchecked' ? [1, 2.2, 0, 0, 0] : edge === 'cut' ? [34, 2.2, 1, 1, 1] : [null, null, null, null, null]);
  assert.deepEqual(incidents, edge === 'cut' ? ['RELEASE'] : edge === 'unchecked' ? ['RELEASE', 'DIRECTOR'] : []);
  if (edge === 'unchecked') {
    // A later rail whose own install left no end row: whether it was checked is unknown.
    const next = openRequest(io, { ...request, target: 'c'.repeat(40) }, at(70)); assert(next.ok);
    openRequest(io, { ...request, kind: 'install', target: 'c'.repeat(40) }, at(71));
    closeRequest(io, { id: next.id, kind: 'rail', door: 'rail run', actor: 'FLEET-LEAD' }, { rc: 0, target: 'c'.repeat(40) }, at(80));
    const [second] = await settleInterruptions(io, at(115));
    assert.equal(second!.checked, null);                              // its own install never ended: not measured, no alarm
    assert.equal(incidents.filter(o => o === 'DIRECTOR').length, 1);
  }
  const out: string[] = [];
  assert.equal(railLedgerView({}, { stateRoot: root, out: l => out.push(l) }), 0);
  assert.match(out.join('\n'), edge === 'unmeasured' ? /배치 멈춤 모름 · 열차 멈춤 모름 · 끊긴 예약 실행 모름/ : /열차 멈춤 2\.2초/);
  return { row, incidents };
}

const ID = 'GOAL-RAIL-INTERRUPTION-LEDGER';
export const simWorldScenarios: readonly SimWorldScenario[] = ([['clean', 'An install that cut nothing leaves one row of zeros'],
  ['cut', 'A cut run, hand turn and landing check are counted and told once'], ['unchecked', 'An install the check never measured is told to RELEASE and DIRECTOR'], ['unmeasured', 'What could not be measured is unknown, never zero']] as [Edge, string][]).map(([edge, title]) => ({
  id: `${ID}-${edge === 'clean' ? 'PROOF' : edge.toUpperCase()}`, title,
  async run(ctx) { ctx.recorder.event('rail-interruption', await interruptionScene(ctx.universeRoot, edge)); return { ok: true }; },
}));
