// ONBOARD-CATCHUP-DESIRED-CHURN — 12-19 19:39·19:52Z `eln res onboard aws2` stopped twice at catchup: ① «desired changed before rail»
// (desired moved 155c9b → ffdff5 → 5d46aa in minutes) ② «rail exit 3» (rail-now's HQ-local install failed while aws2 itself got
// 0.4.20) — the onboard never reached the smoke canary. Contract: a retryable catchup reason → a fresh catchup (capped) that reads the
// newest desired and the remote version first; any other reason or an exhausted cap stays one incident.
// Real code: onboardHost (the `eln res onboard` driver) ⊕ catchupRetryReason. Fake: the actuator — its catchup answers with
// rail-catchup.py's own event rows (status · reason · desiredSha · installedSha). No shadow path.
//   C1 desired churns twice (before / during rail) then READY → catchup PASS → auth → smoke → registered
//   C2 rail exit 3 on HQ while the remote installed → the next attempt reads «already current» → registered
//   E1 a non-retryable reason (phase forbids rail) → one incident at catchup, one attempt
//   E2 desired never settles → incident after 1 + cap attempts (never an endless loop)
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { onboardHost, type OnboardOutcome } from '../../../res-graphs/onboard-door.js';
import { catchupRetries } from '../../../res-graphs/res-nodes.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const NOW = new Date('2026-12-19T19:39:00.000Z');
const SHA = ['155c9b', 'ffdff5', '5d46aa'].map(p => p.padEnd(40, '0'));
const event = (status: 'READY' | 'BLOCKED', reason: string, desired: string, installed: string | null = null) =>
  JSON.stringify({ time: NOW.toISOString(), host: 'aws2', status, reason, desiredSha: desired, installedSha: installed });

async function run(ctx: SimWorldScenarioContext, name: string, catchup: (attempt: number) => { status: number; stdout: string }) {
  const root = join(ctx.universeRoot, name); mkdirSync(root, { recursive: true });
  const calls: string[] = []; let attempt = 0;
  const saved = process.env.ELANOUS_RES_SMOKE_PR;
  process.env.ELANOUS_RES_SMOKE_PR = '48235'; // the smoke canary runs (12-19: the desk's real-placement GREEN on #48235)
  let out: OnboardOutcome;
  try {
    out = await onboardHost(root, 'aws2', { requester: 'OP', reason: 'aws2 편입 12-19' }, { now: () => NOW,
      actuate: (step) => {
        calls.push(step);
        if (step === 'detect') return { status: 0, stdout: '{"os":"linux","cpus":8,"ramGiB":32,"container":"docker","wsl":false}\n', stderr: '' };
        if (step === 'catchup') { const r = catchup(++attempt); return { ...r, stderr: r.status ? 'catchup blocked' : '' }; }
        return { status: 0, stdout: `${step} ok\n`, stderr: '' };
      } });
  } finally { if (saved === undefined) delete process.env.ELANOUS_RES_SMOKE_PR; else process.env.ELANOUS_RES_SMOKE_PR = saved; }
  const receipts = readFileSync(join(root, 'receipts.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as { kind: string; why?: string });
  return { out, calls, attempts: attempt, retries: receipts.filter(r => r.kind === 'onboard-catchup-retry').map(r => r.why) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ONBOARD-CATCHUP-DESIRED-CHURN',
  title: 'eln res onboard: catchup retries through desired churn and an HQ-local rail failure (capped) and finishes smoke',
  async run(ctx) {
    const fails: string[] = [];
    // C1 — desired churns twice, then the rail lands
    const c1 = await run(ctx, 'c1', n => n === 1 ? { status: 1, stdout: `${event('BLOCKED', 'desired changed before rail', SHA[0]!)}\n` }
      : n === 2 ? { status: 1, stdout: `${event('BLOCKED', 'desired changed during rail', SHA[1]!)}\n` }
      : { status: 0, stdout: `${event('READY', 'verified', SHA[2]!, SHA[2]!)}\n` });
    ctx.recorder.event('onboard.catchup', { case: 'C1 desired churn', outcome: c1.out.outcome, calls: c1.calls, retries: c1.retries });
    if (c1.out.outcome !== 'registered' || c1.attempts !== 3 || c1.calls.join() !== 'detect,sanitize,catchup,catchup,catchup,auth,smoke') fails.push(`C1 ${c1.out.outcome} ${c1.calls.join()}`);
    // C2 — HQ-local rail exit 3; the remote got it → the next attempt reads «already current»
    const c2 = await run(ctx, 'c2', n => n === 1 ? { status: 1, stdout: `${event('BLOCKED', 'rail exit 3', SHA[2]!)}\n` } : { status: 0, stdout: `${event('READY', 'already current', SHA[2]!, SHA[2]!)}\n` });
    ctx.recorder.event('onboard.catchup', { case: 'C2 rail exit 3', outcome: c2.out.outcome, calls: c2.calls, retries: c2.retries });
    if (c2.out.outcome !== 'registered' || c2.attempts !== 2 || !c2.calls.includes('smoke')) fails.push(`C2 ${c2.out.outcome} ${c2.calls.join()}`);
    // E1 — a non-retryable reason → one attempt, one incident at catchup
    const e1 = await run(ctx, 'e1', () => ({ status: 1, stdout: `${event('BLOCKED', 'phase FREEZE forbids rail', SHA[2]!)}\n` }));
    ctx.recorder.event('onboard.catchup', { case: 'E1 not retryable', outcome: e1.out.outcome, attempts: e1.attempts });
    if (e1.out.outcome !== 'incident' || e1.out.step !== 'catchup' || e1.attempts !== 1 || e1.calls.includes('smoke')) fails.push(`E1 ${JSON.stringify(e1.out)} attempts ${e1.attempts}`);
    // E2 — desired never settles → incident after 1 + cap attempts
    const e2 = await run(ctx, 'e2', n => ({ status: 1, stdout: `${event('BLOCKED', 'desired changed before rail', SHA[n % 3]!)}\n` }));
    ctx.recorder.event('onboard.catchup', { case: 'E2 endless churn', outcome: e2.out.outcome, attempts: e2.attempts });
    if (e2.out.outcome !== 'incident' || e2.attempts !== 1 + catchupRetries() || catchupRetries() !== 2) fails.push(`E2 ${e2.out.outcome} attempts ${e2.attempts} ≠ 1 + ${catchupRetries()} (policy 2)`);
    return fails.length ? { ok: false, diff: fails.join(' · ') } : { ok: true };
  },
}];
