// RUN-DOCTOR-RED-STAGE-EXIT — replays 12-14: the light pregate SUMMARY lists EVERY stage as «name:exit» (diff-check:0 · focused:1 ·
// changed-tsc:1 · ratchet:0) and keeps receipt.json beside it (no red.tar). The doctor read «last stage = failed stage» and the
// receipt only from red.tar, so 317 of 625 REDs in 24h were «ratchet:0-red / ratchet:1-red — 분류 밖 RED», a 124 timeout inside a
// stage never reached the L5 other-host retry, and re_success_ratio sat at 0.27 for 18 h.
// Drives the REAL liveDeps(...).redGates over a real PREGATE-RED lane in the sim universe → diagnoseRed:
//   1) focused:1 then ratchet:0                → focused-new-failure (content · author) — not «ratchet:0-red»
//   2) focused:124 (timeout inside the stage)  → focused-timeout@host (infra · L5 retry on another host)
//   3) every stage :0 on a RED · failure ratchet → rules-and-ratchets (content)
//   4) ratchet:1 (the rules suite)              → rules-and-ratchets (content)
//   5) the full lane (plain names · real red.tar · last step 124) → changed-tsc-timeout@host (infra · L5)
//   6) every stage :0 · failure MAIN_MERGE_CONFLICT · a pre-fix empty cached fact → merge-main-conflict (re-read, not reused)
// Each seed shifts hosts and PR numbers; no «unknown» class may remain.
import { spawnSync } from 'node:child_process';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { diagnoseRed, liveDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { pregateLane } from '../../../loop-agent/bodies/run-lifecycle-shared.js';
import { loadCard } from '../../../loop-agent/card.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

interface Row { readonly pr: number; readonly stages: string[]; readonly receipt: Record<string, unknown> | null; readonly tar?: Record<string, unknown>; readonly want: { cls: string; kind: string }; readonly staleCache?: boolean }

function lane(seed: number): Row[] {
  const host = seed % 2 ? 'minim5' : 'msb1';
  const pr = 46000 + seed * 10;
  const steps = (exits: Array<[string, number]>) => exits.map(([name, exit]) => ({ name, exit }));
  return [
    { pr, stages: ['diff-check:0', 'focused:1', 'changed-tsc:1', 'ratchet:0'], receipt: { status: 'RED', failure: 'focused', steps: steps([['diff-check', 0], ['focused', 1], ['changed-tsc', 1], ['ratchet', 0]]) },
      want: { cls: 'focused-new-failure', kind: 'content' } },
    { pr: pr + 1, stages: ['diff-check:0', 'focused:124', 'changed-tsc:0', 'ratchet:0'], receipt: { status: 'RED', failure: 'focused', steps: steps([['diff-check', 0], ['focused', 124], ['changed-tsc', 0], ['ratchet', 0]]) },
      want: { cls: `focused-timeout@${host}`, kind: 'infra' } },
    { pr: pr + 2, stages: ['diff-check:0', 'focused:0', 'changed-tsc:0', 'ratchet:0'], receipt: { status: 'RED', failure: 'ratchet', steps: steps([['diff-check', 0], ['focused', 0], ['changed-tsc', 0], ['ratchet', 0]]) },
      want: { cls: 'rules-and-ratchets', kind: 'content' } },
    { pr: pr + 3, stages: ['diff-check:0', 'focused:0', 'changed-tsc:0', 'ratchet:1'], receipt: { status: 'RED', failure: 'ratchet', steps: steps([['diff-check', 0], ['focused', 0], ['changed-tsc', 0], ['ratchet', 1]]) },
      want: { cls: 'rules-and-ratchets', kind: 'content' } },
    // the full lane: plain stage names, stops at the failure, receipt packed in red.tar — its last step exit 124 = timeout → L5
    { pr: pr + 4, stages: ['merge-main', 'changed-tsc'], receipt: null, tar: { status: 'RED', failure: 'changed-tsc_RED', steps: steps([['merge-main', 0], ['changed-tsc', 124]]) },
      want: { cls: `changed-tsc-timeout@${host}`, kind: 'infra' } },
    // every stage 0 and a non-stage failure: the cause stays the receipt's (merge conflict), never a passing stage
    { pr: pr + 5, stages: ['diff-check:0', 'focused:0'], receipt: { status: 'RED', failure: 'MAIN_MERGE_CONFLICT (main 위 재적층 필요)', steps: steps([['diff-check', 0], ['focused', 0]]) },
      want: { cls: 'merge-main-conflict', kind: 'content' }, staleCache: true },
  ];
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const rows: Array<{ seed: number; pr: number; stage: string; exit: number | null; cls: string; kind: string }> = [];
  for (const seed of [1, 2, 3, 4, 5]) {
    const seatRoot = join(ctx.universeRoot, `seed-${seed}`, 'seat-state');
    const stateRoot = join(ctx.universeRoot, `seed-${seed}`, 'state');
    const red = pregateLane('PREGATE-RED', seatRoot);
    const now = new Date(Date.parse('2026-12-14T09:00:00Z') + seed * 60_000);
    const host = seed % 2 ? 'minim5' : 'msb1';
    const want = new Map<number, Row['want']>();
    const staleKeys: string[] = [];
    for (const r of lane(seed)) {
      const head = `${r.pr.toString(16)}abcdef0123`.slice(0, 12);
      const dir = join(red, `${r.pr}-${head}-${host}`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'SUMMARY.json'), JSON.stringify({ pr: r.pr, head, host, status: 'RED', mode: 'light', stages: r.stages }));
      if (r.receipt) writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ pr: r.pr, head, host, ...r.receipt }));
      if (r.tar) {   // the full lane packs receipt.json in red.tar — the doctor's real tar read
        const pack = join(ctx.universeRoot, `seed-${seed}`, `pack-${r.pr}`);
        mkdirSync(pack, { recursive: true });
        writeFileSync(join(pack, 'receipt.json'), JSON.stringify({ pr: r.pr, head, host, ...r.tar }));
        const t = spawnSync('tar', ['-cf', join(dir, 'red.tar'), '-C', pack, 'receipt.json'], { encoding: 'utf8' });
        if (t.status !== 0) return fail('tar pack failed', t.stderr);
      }
      const at = new Date(now.getTime() - 90 * 60_000);
      utimesSync(dir, at, at);
      want.set(r.pr, r.want);
      // a fact cached by the pre-fix doctor (tar only → empty facts) for a light RED: must be read again, not reused
      if (r.staleCache) staleKeys.push(JSON.stringify([dir, at.getTime()]));
    }
    const deps = liveDeps(stateRoot, 'RUN-DOCTOR', { seatRoot });
    const marks: Record<string, string> = staleKeys.length ? { 'red:receipt-facts': JSON.stringify(staleKeys.map(k => [k, { exit: null, failure: null, focused: [] }])) } : {};
    // the doctor's own window / receipt timeout from run-doctor/agent.yaml (bodies hold no default)
    const gates = await withPolicies(loadCard('run-doctor').policies ?? {}, async () => deps.redGates(now, { marks, remainingMs: () => 60_000 }));
    if (!gates || gates.length !== want.size) return fail('red lane not read', `seed ${seed}: gates ${gates?.length ?? 'null'} want ${want.size}`);
    for (const g of gates) {
      const d = diagnoseRed(g);
      const w = want.get(g.pr!);
      rows.push({ seed, pr: g.pr!, stage: g.stage, exit: g.exit, cls: d.cls, kind: d.kind });
      if (!w || d.cls !== w.cls || d.kind !== w.kind) return fail('wrong diagnosis', `seed ${seed} #${g.pr} stage ${g.stage} exit ${g.exit} → ${d.cls}/${d.kind} want ${w?.cls}/${w?.kind}`);
    }
  }
  if (rows.some(r => r.kind === 'unknown')) return fail('unknown class left', JSON.stringify(rows.filter(r => r.kind === 'unknown')));
  ctx.recorder.event('run-doctor-red-stage-exit', { engine: ctx.engine, rows });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RUN-DOCTOR-RED-STAGE-EXIT',
    title: 'run-doctor reads the failed stage of a light pregate RED («name:exit» · receipt.json beside SUMMARY) — no «ratchet:0-red» unknowns · stage timeouts reach the L5 retry',
    run,
  },
];
