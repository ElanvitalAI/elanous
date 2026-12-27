// WIN-REAL-MACHINE-STANDING-EXECUTOR (12-18 · land refusal #2 win-real-machine-missing 14/h over 8 PRs) — the scene.
// The Windows receipt runner treated «no host» as a spent attempt: three no-host ticks wrote the handoff «실기 불가 · OP waive
// 필요» and the runner never looked at that head again — so a held PR waited for a supervisor even after a Windows host came
// back (HQ journal 12-19: 152 of the last 200 rows no-host). The real runOnce over a seeded repo, ledger and journal:
// C1 no host → a wait: no journal row, no attempt, no handoff, every tick · the queue KPI (queued · oldest hold age in minutes).
// C2 a head handed off by the OLD no-host rule is picked up the moment a host is registered (attempt 1 · not «idle»).
// E1 real failed attempts still hand off at max_attempts and stay handed off (idle) — the wait rule does not loop on failures.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { appendLedger, type PrInfo } from '../../../land-graph/land-graph.js';
import { winStore } from '../../../land-graph/win-real-machine.js';
import { runOnce, runnerJournal, runnerPolicy, winQueueAge } from '../../../land-graph/win-receipt-runner.js';
import type { SimWorldScenario } from '../types.js';

function seed(root: string) {
  const repo = join(root, 'repository'); mkdirSync(repo, { recursive: true });
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...a],
    { cwd: repo, encoding: 'utf8' }).trim();
  const put = (f: string, v: string) => { mkdirSync(dirname(join(repo, f)), { recursive: true }); writeFileSync(join(repo, f), v); };
  git('init', '-q'); put('src/ux-sim/simkit/run.ts', 'export {}'); git('add', '.'); git('commit', '-qm', 'base');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  put('src/platform/win-device.ts', 'export const device = true;'); put('src/platform/win-device.test.ts', 'test');
  git('add', '-f', '.'); git('commit', '-qm', 'native');
  return { repo, head: git('rev-parse', 'HEAD') };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-REAL-MACHINE-STANDING-EXECUTOR',
  title: 'the Windows receipt runner waits for a host instead of handing a held PR off, and picks it up once a host is registered',
  async run(ctx) {
    const root = ctx.universeRoot;
    const { repo, head } = seed(root);
    const policy = runnerPolicy();
    let clock = Date.parse('2026-12-19T06:00:00Z');
    const pr = (number: number): PrInfo => ({ number, head, files: ['src/platform/win-device.ts'], title: 'native', author: 'OP', base: 'main', draft: false, state: 'OPEN' });
    const open = [pr(48230)];
    appendLedger(root, { pr: 48230, head, at: new Date(clock).toISOString(), mode: 'live', event: 'decision', action: 'hold', why: 'win-real-machine-missing' });
    let hostUp = false;
    const args: Parameters<typeof runOnce>[0] = {
      root, repo, store: winStore(root, () => head), open: () => open, now: () => clock,
      hosts: () => hostUp ? [{ host: head.slice(0, 12), tags: ['os:windows', 'role:' + policy.host_role, policy.host_tag], roles: [], hq: false, paid: false, paidApproved: false, health: 'healthy' }] : [],
      remote: () => ({ status: 255, stdout: '' }),   // the host answers nothing usable: a real (failed) attempt
    };
    const journal = runnerJournal(root);
    const rows = () => existsSync(journal) ? readFileSync(journal, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { reason: string; attempt: number; handoff?: string }) : [];
    // C1 — no host, three ticks 40 minutes apart
    const waits: unknown[] = [];
    for (let i = 0; i < 3; i++) { clock += 40 * 60_000; const r = await runOnce(args) as Record<string, unknown>; waits.push([r.reason, r.queued, r.oldestAgeMin]); }
    const afterWait = rows().length;
    // C2 — the old rule's handoff rows for this head (three no-host attempts), then a host is registered
    mkdirSync(dirname(journal), { recursive: true });
    for (let a = 1; a <= 3; a++) appendFileSync(journal, JSON.stringify({ at: new Date(clock - (4 - a) * 600_000).toISOString(), pr: 48230, head, attempt: a, reason: 'no-host',
      ...(a === 3 ? { handoff: policy.handoff.ko } : {}) }) + '\n');
    hostUp = true;
    const picked = await runOnce(args) as { reason: string; attempt?: number; handoff?: string };
    // A legacy wait after a real failure must preserve both its retry time and spent attempt.
    appendFileSync(journal, JSON.stringify({ at: new Date(clock).toISOString(), pr: 48230, head,
      attempt: policy.max_attempts, reason: 'no-host', handoff: policy.handoff.ko }) + '\n');
    const backoff = (await runOnce(args)).reason;
    // E1 — failed attempts up to max_attempts hand off, then idle
    const tail: string[] = [];
    for (let i = 1; i < policy.max_attempts; i++) { clock += policy.backoff_sec * 1000; const r = await runOnce(args) as { reason: string; handoff?: string }; tail.push(r.reason + (r.handoff ? '+handoff' : '')); }
    clock += policy.backoff_sec * 1000;
    const finalTick = (await runOnce(args)).reason;
    const attempts = rows().filter(r => r.reason !== 'no-host').map(r => r.attempt);
    // No new land decisions after the handoff, receipt or closure.
    for (const [number, minutes] of [[48231, 30], [48232, 20], [48233, 7]] as const) {
      open.push(pr(number));
      appendLedger(root, { pr: number, head, at: new Date(clock - minutes * 60_000).toISOString(),
        mode: 'live', event: 'decision', action: 'hold', why: 'win-real-machine-missing' });
    }
    args.store.write({ pr: 48231, head, host: head.slice(0, 12), result: 'pass', summary: '1 pass · 0 fail' });
    open.find(item => item.number === 48232)!.state = 'CLOSED';
    hostUp = false;
    const wait = await runOnce(args);
    const queue = winQueueAge(args, clock);
    const x64Label = policy.prl.x64_sensitive.labels[0];
    assert(x64Label);
    open.find(item => item.number === 48233)!.labels = [x64Label];
    assert.deepEqual(await runOnce(args), { reason: 'no-host', pr: 48233, head, queued: 1, oldestAgeMin: 7 });
    open.find(item => item.number === 48233)!.state = 'CLOSED';
    const empty = winQueueAge(args, clock);
    const seen = { backoff, attempts, wait, queue, empty, waits, afterWait, picked: { real: picked.reason !== 'idle' && picked.reason !== 'no-host', attempt: picked.attempt ?? null, handoff: !!picked.handoff },
      tailHandsOff: tail.at(-1)?.endsWith('+handoff') ?? false, finalTick };
    ctx.recorder.event('win-standing-executor', seen);
    const want = { backoff: 'idle', attempts: Array.from({ length: policy.max_attempts }, (_, i) => i + 1),
      wait: { reason: 'no-host', pr: 48233, head, queued: 1, oldestAgeMin: 7 },
      queue: { queued: 1, oldestAgeMin: 7 }, empty: { queued: 0, oldestAgeMin: null }, waits: [['no-host', 1, 40], ['no-host', 1, 80], ['no-host', 1, 120]], afterWait: 0, picked: { real: true, attempt: 1, handoff: false },
      tailHandsOff: true, finalTick: 'idle' };
    return JSON.stringify(seen) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'standing executor', diff: JSON.stringify({ seen, want }) };
  },
}];
