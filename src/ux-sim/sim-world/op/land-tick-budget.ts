// OP-ELAN-LANDING-AUDITOR scene S2 (내부 문서 `ELAN-COORDINATOR` §8b) ⊕ the 12-09 night's refusal edges, through the real
// entry point runAudit (src/kit/landing-audit/live.ts) on a temp state root. The eln door is the external boundary: a recorder.
// Expectations are literals: each class heals itself with an owner row, the next audit verifies the first class, the succession
// climbs owner → up when it does not shrink, and a dead receiver gets a succession row instead of a prescription.
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadAuditPolicy } from '../../../kit/landing-audit/index.js';
import { readAudits, runAudit, type ActRunner } from '../../../kit/landing-audit/live.js';
import type { SimWorldScenario } from '../types.js';

const H = 3_600_000; // not-policy: unit conversion
const T0 = Date.parse('2026-12-09T00:30:00Z');
const iso = (ms: number) => new Date(ms).toISOString();

type Row = Record<string, unknown>;
function hourRows(at: number, opts: { classifyHolds: number }): { train: Row[]; ledger: Row[] } {
  const t = (k: number) => iso(at - 50 * 60_000 + k * 60_000);
  const train: Row[] = [];
  const ledger: Row[] = [];
  // ① classify-red hold cycling on two cars
  for (let k = 0; k < opts.classifyHolds; k++) train.push({ at: t(k), event: 'train.parked', pr: k % 2 ? 44393 : 43408, head: k % 2 ? 'a'.repeat(40) : 'b'.repeat(40), why: 'hold: red that is not clearly the car (classify-red hold) — HOLD' });
  // ② a real ratchet violation of one car
  ledger.push({ at: t(10), event: 'decision', action: 'refuse', cls: 'pregate-red', pr: 44506, head: 'c'.repeat(40), why: 'pregate RED: ratchet=1 · event: gate-desk-pregate-light' });
  ledger.push({ at: t(11), event: 'decision', action: 'refuse', cls: 'pregate-red', pr: 44506, head: 'c'.repeat(40), why: 'pregate RED: ratchet=1 · event: gate-desk-pregate-light' });
  // ③ red only on one host while others are green
  train.push({ at: t(12), event: 'train.shard', shard: 'tsc', host: 'host-a', verdict: 'red', commit: 'd'.repeat(40) });
  train.push({ at: t(13), event: 'train.shard', shard: 'tsc', host: 'host-b', verdict: 'green', commit: 'd'.repeat(40) });
  // ④ repair lane conflict
  train.push({ at: t(14), event: 'train.parked', pr: 44403, head: 'e'.repeat(40), why: 'repair-lane: conflict · base 1 · main 2' });
  ledger.push({ at: t(14), event: 'decision', action: 'skip', cls: 'merge-conflict', pr: 44403, head: 'e'.repeat(40), why: 'repair lane: semantic conflict — the author reworks' });
  // ⑤ review hold
  train.push({ at: t(15), event: 'train.parked', pr: 44197, head: 'f'.repeat(40), why: 'review hold (queued): review fail by terra on this head' });
  ledger.push({ at: t(15), event: 'decision', action: 'refuse', cls: 'review-must-fix', pr: 44197, head: 'f'.repeat(40), why: 'review FAIL must-fix 1' });
  // ⑥ a card that reached nobody (held · no recipient) ⊕ a case-mail card (`to: []` but the case names its owner — not ownerless)
  ledger.push({ at: t(16), event: 'card', cls: 'held', pr: 43719, head: '9'.repeat(40), to: [] });
  ledger.push({ at: t(16), event: 'card', cls: 'needs-finisher', pr: 43720, head: '8'.repeat(40), to: [], why: 'incident mail (case pr-43720-needs-finisher)' });
  // noise that is not a refusal
  train.push({ at: t(17), event: 'train.landed', pr: 1 });
  return { train, ledger };
}

function writeLedgers(root: string, rows: { train: Row[]; ledger: Row[] }) {
  const lg = join(root, 'land-graph');
  mkdirSync(lg, { recursive: true });
  writeFileSync(join(lg, 'train.jsonl'), rows.train.map(r => JSON.stringify(r)).join('\n') + '\n');
  writeFileSync(join(lg, 'ledger.jsonl'), rows.ledger.map(r => JSON.stringify(r)).join('\n') + '\n');
}
function tick(root: string, agent: string, file: string, atMs: number) {
  const d = join(root, 'loop-agents', agent); mkdirSync(d, { recursive: true });
  const p = join(d, file); writeFileSync(p, '{}'); utimesSync(p, atMs / 1000, atMs / 1000);
}

export function runLandTickBudget(root: string) {
  const calls: string[][] = [];
  const run: ActRunner = argv => { calls.push([...argv]); return { rc: 0, out: 'ok' }; };
  const policy = loadAuditPolicy();
  // {branch} of repair-one: the ratchet car's head is a remote branch tip · the repair-lane car's head is not (branch-unknown edge)
  const branchOf = (head: string) => (head === 'c'.repeat(40) ? 'OP/ratchet-car' : null);
  // the review loop is down on audit 1 (its tick 3 h old) — its review-hold share becomes a succession row to its up
  const live = (at: number, reviewLoopUp: boolean) => {
    tick(root, 'train-manager', 'train-supervision.json', at - 5 * 60_000);
    tick(root, 'review-loop', 'last-tick.json', reviewLoopUp ? at - 5 * 60_000 : at - 3 * H);
    for (const a of ['guardian', 'run-doctor', 'fed-auditor', 'steward-mail']) tick(root, a, 'last-tick.json', at - 5 * 60_000);
  };
  const audits = [];
  // Audit 1..3: classify-red hold stays first (12 → 12 → 12).
  for (const [n, at] of [T0, T0 + H, T0 + 2 * H].entries()) {
    writeLedgers(root, hourRows(at, { classifyHolds: 12 }));
    live(at, n > 0);
    audits.push(runAudit({ stateRoot: root, nowMs: at, run, policy, branchOf }));
  }
  // Audit 4: it shrank (12 → 2) → verified, no succession.
  const at4 = T0 + 3 * H;
  writeLedgers(root, hourRows(at4, { classifyHolds: 2 }));
  live(at4, true);
  audits.push(runAudit({ stateRoot: root, nowMs: at4, run, policy, branchOf }));
  // Edge: a window of cards with no recipient only — the org sensor (FED-AUDITOR) does not consume prescriptions (ELAN-CENSUS-1209
  // #20) → its share goes to the stand-in (RUN-DOCTOR) as an owner-request row per PR.
  const edgeRoot = join(root, 'ownerless-edge');
  writeLedgers(edgeRoot, { train: [], ledger: [
    ...[43719, 43721].map((pr, k): Row => ({ at: iso(T0 - (10 + k) * 60_000), event: 'card', cls: 'held', pr, head: '9'.repeat(40), to: [] })),
    { at: iso(T0 - 5 * 60_000), event: 'card', cls: 'needs-finisher', pr: 43722, head: '9'.repeat(40), to: [], why: 'incident mail (case pr-43722-needs-finisher)' },
  ] });
  for (const a of ['train-manager', 'guardian', 'review-loop', 'run-doctor', 'fed-auditor']) tick(edgeRoot, a, a === 'train-manager' ? 'train-supervision.json' : 'last-tick.json', T0 - 60_000);
  const ownerless = runAudit({ stateRoot: edgeRoot, nowMs: T0, run, policy, branchOf });
  return { audits, calls, stored: readAudits(root).length, ownerless };
}

export function landTickBudgetFailures(scene: ReturnType<typeof runLandTickBudget>): string[] {
  const f: string[] = [];
  const [a1, a2, a3, a4] = scene.audits.map(a => ('reason' in a ? null : a));
  if (!a1 || !a2 || !a3 || !a4) return ['an audit returned a reason'];
  const acts1 = a1.acts.map(a => `${a.class}:${a.act}:${a.pr ?? a.host}`);
  if (a1.first?.class !== 'classify-red-hold' || a1.first.owner !== 'TRAIN-MANAGER' || a1.first.step !== 0) f.push(`a1 first ${JSON.stringify(a1.first)}`);
  for (const must of ['classify-red-hold:reclassify-request:43408', 'classify-red-hold:reclassify-request:44393', 'ratchet-violation:repair-one:44506',
    'host-only-red:quarantine-request:host-a', 'repair-lane-conflict:repair-one:44403',
    'repair-lane-conflict:author-notice:44403', 'review-hold:reviewer-reassign-request:44197']) {
    if (!acts1.includes(must)) f.push(`a1 missing act ${must}`);
  }
  // the dead review loop: no prescription to it · a succession row to its up · the act goes to the next live owner
  if (a1.receivers['REVIEW-LOOP'] !== 'down') f.push(`a1 review loop ${a1.receivers['REVIEW-LOOP']}`);
  if (a1.acts.some(a => a.owner === 'REVIEW-LOOP')) f.push('a1 prescribed to a dead receiver');
  if (!a1.succession.some(s => s.from === 'REVIEW-LOOP' && s.rc === 0)) f.push('a1 no succession row for the dead review loop');
  if (a1.top.length !== 5) f.push(`a1 top ${a1.top.length}`);
  // six classes in the window, top 5 acted on: the sixth (one ownerless card · ties broken by name) is counted in total only
  if (a1.total !== 20) f.push(`a1 total ${a1.total}`);
  if (!a1.acts.every(a => a.owner && (a.rc === 0 || a.out?.startsWith('branch-unknown')))) f.push('a1 an act without owner or rc');
  // repair-one carries --branch <the remote branch at head> · no branch at that head = skipped and recorded, never run without it
  const ratchet = a1.acts.find(a => a.act === 'repair-one' && a.pr === 44506);
  if (ratchet?.argv.join(' ') !== `land repair one 44506 --head ${'c'.repeat(40)} --branch OP/ratchet-car` || ratchet.rc !== 0) f.push(`a1 repair-one argv ${ratchet?.argv.join(' ')}`);
  const lane = a1.acts.find(a => a.act === 'repair-one' && a.pr === 44403);
  if (lane?.rc !== null || !lane.out?.startsWith('branch-unknown') || scene.calls.some(c => c.includes('{branch}'))) f.push(`a1 branch-unknown edge ${JSON.stringify(lane)}`);
  // host-only red goes to the guardian · the no-consume org sensor's ownerless card share goes to the stand-in
  if (a1.acts.find(a => a.act === 'quarantine-request')?.owner !== 'GUARDIAN') f.push('quarantine not to GUARDIAN');
  const ownerless = a1.top.find(t => t.id === 'ownerless-card');
  if (ownerless && a1.acts.find(a => a.class === 'ownerless-card')?.owner !== 'RUN-DOCTOR') f.push('ownerless card share not handed to the stand-in');
  // audit 2: not shrunk → step 1 = up of TRAIN-MANAGER (COS) · same-head acts never repeated
  if (!a2.verify || a2.verify.cleared || a2.first?.step !== 1 || a2.first.owner !== 'COS') f.push(`a2 ${JSON.stringify({ v: a2.verify, first: a2.first })}`);
  if (a2.acts.some(a => a.class === 'ratchet-violation')) f.push('a2 repeated a same-head act');
  if (!a2.succession.some(s => s.to === 'COS' && s.rc === 0)) f.push('a2 no succession row to COS');
  // audit 3: still first → the chain reaches the think layer → one escalation · no mechanical act on its behalf
  if (a3.escalate?.to !== 'OP' || a3.first?.owner !== 'OP') f.push(`a3 no escalation ${JSON.stringify(a3.first)}`);
  if (a3.acts.some(a => a.class === 'classify-red-hold')) f.push('a3 acted on behalf of the think layer');
  // audit 4: verified, no escalation
  if (!a4.verify?.cleared || a4.escalate) f.push(`a4 ${JSON.stringify({ v: a4.verify, e: a4.escalate })}`);
  if (scene.stored !== 4) f.push(`stored ${scene.stored}`);
  const o = 'reason' in scene.ownerless ? null : scene.ownerless;
  if (!o || o.first?.class !== 'ownerless-card' || o.receivers['FED-AUDITOR'] !== 'no-consume'
    || JSON.stringify(o.acts.map(a => `${a.act}:${a.owner}:${a.pr}`)) !== JSON.stringify(['owner-request:RUN-DOCTOR:43721', 'owner-request:RUN-DOCTOR:43719'])) {
    f.push(`ownerless edge ${JSON.stringify(o?.acts.map(a => `${a.act}:${a.owner}:${a.pr}`))}`);
  }
  return f;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'land-tick-budget',
  title: 'The landing auditor heals each refusal class with an owner row, verifies the first class and climbs the succession',
  async run(ctx) {
    const scene = runLandTickBudget(ctx.universeRoot);
    ctx.recorder.event('op.landing-audit', { audits: scene.audits });
    const failures = landTickBudgetFailures(scene);
    return failures.length ? { ok: false, diff: failures.join(', ') } : { ok: true };
  },
}];
