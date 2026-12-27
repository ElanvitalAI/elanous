// FLEET-RED-OF-ASKED-GOALS-IS-REPAIRED — 12-26: since 06:48 KST the fleet's own first check was RED for 22 pull requests of asked goals, and each ended for good
// with «unknown board kind for version «ask»»; a draft that got a new head by hand was never measured again.
// Real: nodePregate, its ledger, the policy file, the receipt reading. Given: the open list, the server's answer, GitHub.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePregate, readLedger, type ConductorDeps, type PregateRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

const head = 'a'.repeat(40), next = 'b'.repeat(40), now = new Date('2026-12-26T00:20:00Z');
const row = (pr: number, state: PregateRow['state'] = 'red'): PregateRow => ({ pr, head, state, cell: null, world: null, version: 'ask', host: 'gate-a', tried: ['gate-a'], requeues: 2, at: '2026-12-26T00:00:00Z' });
const refusal = 'Pregate RED repair refused: unknown board kind for version «ask»';
const scene = (id: string, title: string, run: (dir: string) => void): SimWorldScenario => ({ id, title, async run(ctx) { const dir = join(ctx.universeRoot, id); mkdirSync(dir, { recursive: true }); run(dir); ctx.recorder.event(id, { ok: true }); return { ok: true }; } });
function setup(dir: string, rows: PregateRow[], listed: Array<{ number: number; headRefOid: string; headRefName: string; isDraft: boolean }>, goals: Record<string, unknown> = {}) {
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: Object.fromEntries(rows.map(r => [r.pr, r])) }));
  const base = loadFleetConductorPolicy();
  const policy = { ...base, foreignPr: { ...base.foreignPr!, ownBranch: /^fleet\// } };
  const d: ConductorDeps = { dir, now, runId: 'sim-asked-red', policy, ports: {
    hosts: () => [], openPrsStrict: () => ({ prs: listed, fetchedAt: now.getTime() }),
    pregatePoll: () => null, pregateStart: () => ({ ok: true, detail: 'started' }), prView: () => null,
    boards: () => [], boardList: () => [], boardSet: () => false, throughput: () => ({ lands: 0, target: 0 }),
    brain: async () => null, accountPin: () => ({ account: null, why: 'sim' }), launch: () => ({ ok: false, detail: 'unused' }),
    readBatch: () => null, prReady: () => false, mail: () => false,
  } };
  return d;
}
const listed = (pr: number, oid = next, branch = 'fleet/work', isDraft = true) => ({ number: pr, headRefOid: oid, headRefName: branch, isDraft });
function sealed(dir: string, version: string, branch: string) {
  const r = { ...row(91, 'running'), version, startedAt: now.toISOString() }, d = setup(dir, [r], []);
  const focused = 'src/search.test.ts:\nerror: expect(received).toBe(expected)\n(fail) fast invariant [0.12ms]\n\n 0 pass\n 1 fail\n';
  const hash = (s: string) => createHash('sha256').update(s).digest('hex');
  const receipt = JSON.stringify({ pr: 91, head, status: 'RED', failure: 'FOCUSED_NEW_FAILURE', steps: [{ name: 'focused', exit: 1 }, { name: 'baseline-focused', exit: 0 }], rawSha256: { 'focused.raw': hash(focused) } });
  writeFileSync(join(dir, 'receipt.json'), receipt); writeFileSync(join(dir, 'focused.raw'), focused);
  d.ports.pregatePoll = () => ({ rc: 1, lastLine: JSON.stringify({ status: 'RED', head, receipt: '/worker/receipt.json', receiptSha256: hash(receipt) }) });
  d.ports.pregateRedEvidence = () => ({ receipt: readFileSync(join(dir, 'receipt.json'), 'utf8'), focused: readFileSync(join(dir, 'focused.raw'), 'utf8') });
  d.ports.prView = () => ({ state: 'OPEN', isDraft: true, head, branch });
  nodePregate(d); return { l: readLedger(d), events: readFileSync(join(dir, 'events.jsonl'), 'utf8') };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [
  scene('FLEET-RED-OF-ASKED-GOALS-ASKED-RED', 'The red of an asked goal becomes a repair goal of the same version', dir => { const { l, events } = sealed(dir, 'ask', 'fleet/work'); assert.equal(l.goals['LAND-REPAIR-91']?.version, 'ask'); assert.doesNotMatch(events, /pregate-red-repair-refused/); }),
  scene('FLEET-RED-OF-ASKED-GOALS-NOT-OWN', 'Another owner’s pull request of an unknown board is refused as before', dir => { const { l, events } = sealed(dir, 'mystery', 'other/work'); assert.equal(l.pregates['91']?.state, 'error'); assert.match(events, /pregate-red-repair-refused/); }),
  scene('FLEET-RED-OF-ASKED-GOALS-ONCE-MORE', 'A red refused only for its board is measured once more, not twice', dir => { const d = setup(dir, [{ ...row(1, 'error'), why: refusal }], [listed(1, head)]); nodePregate(d); const l = readLedger(d); assert.equal(l.pregates['1']?.state, 'queued'); l.pregates['1']!.state = 'error'; l.pregates['1']!.why = refusal; writeFileSync(join(dir, 'ledger.json'), JSON.stringify(l)); nodePregate(d); assert.equal(readLedger(d).pregates['1']?.state, 'error'); }),
  scene('FLEET-RED-OF-ASKED-GOALS-NEW-HEAD', 'A draft with a new head is measured again; one with a goal that waits or works, a ready one, another’s and a newer row stay', dir => { const d = setup(dir, [row(1), { ...row(2), repairCell: 'busy' }, row(3), row(4), { ...row(5), at: now.toISOString() }, { ...row(6), repairCell: 'waits' }], [listed(1), listed(2), listed(3, next, 'fleet/work', false), listed(4, next, 'other/work'), listed(5), listed(6)], { busy: { id: 'busy', status: 'placed' }, waits: { id: 'waits', status: 'verified' } }); nodePregate(d); const l = readLedger(d); assert.equal(l.pregates['1']?.head, next); for (const n of [2, 3, 4, 5, 6]) assert.equal(l.pregates[String(n)]?.head, head); assert.equal(readFileSync(join(dir, 'events.jsonl'), 'utf8').split('pregate-new-head').length - 1, 1); }),
  scene('FLEET-RED-OF-ASKED-GOALS-FEW', 'Five in a round, the newest first', dir => { const rows = Array.from({ length: 8 }, (_, i) => row(i + 1)); const d = setup(dir, rows, rows.map(r => listed(r.pr))); nodePregate(d); const l = readLedger(d); assert.deepEqual(rows.filter(r => l.pregates[String(r.pr)]?.head === next).map(r => r.pr), [4, 5, 6, 7, 8]); }),
];
