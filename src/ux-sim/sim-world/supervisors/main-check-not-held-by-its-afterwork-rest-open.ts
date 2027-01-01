// MAIN-CHECK-NOT-HELD-BY-ITS-AFTERWORK-REST-OPEN — real main refresh and wide-check ledger, synthetic gate and PR service.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, watch, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { wideCheckDue, wideCheckPath } from '../../../kit/gate-desk/cheap-check.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { consumeWideCheckAfterMain } from '../../../kit/gate-desk/wide-check.js';
import { serveMainStatus } from '../../../land-graph/train/main-refresh.js';
import { afterMainWideCheck } from '../../../land-graph/train/live.js';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import { recordGreen } from '../../../land-graph/train/main-red-state.js';
import type { MainVerifier } from '../../../land-graph/train/main-red-kpi.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-CHECK-NOT-HELD-BY-ITS-AFTERWORK-REST-OPEN',
  title: 'Main checks do not wait for wide-check after-work',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'state'), file = wideCheckPath(root), head = 'a'.repeat(40);
    mkdirSync(dirname(file), { recursive: true });
    // source: cell MAIN-CHECK-NOT-HELD-BY-ITS-AFTERWORK-REST-OPEN C1.
    const initial = Array.from({ length: 1000 }, (_, n) => JSON.stringify({ pr: n + 1, head, main: head, tests: 1, of: 2, at: '2026-12-01T00:00:00.000Z' })).join('\n') + '\n';
    writeFileSync(file, initial);
    let now = new Date('2026-12-30T00:00:00.000Z'), checks = 0, passes = 0;
    let started!: () => void, release!: () => void, cutDone!: () => void, resumeDone!: () => void, secondDone!: () => void, fifthDone!: () => void;
    const second = new Promise<void>(resolve => { secondDone = resolve; });
    const fifth = new Promise<void>(resolve => { fifthDone = resolve; });
    const inAfterwork = new Promise<void>(resolve => { started = resolve; });
    const blocked = new Promise<void>(resolve => { release = resolve; });
    const cut = new Promise<void>(resolve => { cutDone = resolve; });
    const resumed = new Promise<void>(resolve => { resumeDone = resolve; });
    const verifier = {
      ready: () => true, clock: () => now,
      gate: { tip: () => head, measured: async () => { recordGreen(root, head, now); if (checks === 2) secondDone(); if (checks === 5) fifthDone(); } },
      check: async () => { checks++; return { rc: 0, out: 'GREEN' }; },
      onMainChecked: async () => {
        const pass = ++passes;
        try {
          await consumeWideCheckAfterMain({ stateRoot: root, store: liveDeskStore(root), kinds: loadJobKinds(), checkedMain: head,
            run: { rc: 0, out: 'GREEN' }, now: +now,
            ports: {
              // source: cell C2: cut after half of the 1,000 waiting rows.
              isPrInMain: (pr) => { if (pass === 1 && pr === 501) throw Error('simulated interruption'); return { ok: true, landed: true }; },
              commentPr: async (pr) => { if (pass === 1 && pr === 500) { started(); await blocked; } return true; },
              openBoardCell: () => ({ ok: true, id: 'unused' }),
            } });
        } finally { if (pass === 1) cutDone(); else resumeDone(); }
      },
    } as unknown as MainVerifier;
    // Capture the service's real poll callback so the policy clock can advance without wall-clock sleeping.
    const interval = globalThis.setInterval;
    let tick!: () => void;
    globalThis.setInterval = ((fn: () => void) => { tick = fn; return {} as ReturnType<typeof setInterval>; }) as typeof setInterval;
    let stop: () => Promise<void>;
    try { stop = serveMainStatus(root, verifier); } finally { globalThis.setInterval = interval; }
    try {
      await inAfterwork;
      assert.equal(existsSync(join(root, 'land-rail', 'main-verify.lock')), false, 'verdict must release main lock before after-work');
      const periodMs = opsNumber('main-red.yaml#period_min', root) * 60_000;
      now = new Date(+now + periodMs);
      tick(); await second;
      assert.equal(checks, 2, 'the scheduled check must run while after-work is waiting');
      release(); await cut;
      // Let the after-work lock release after the interrupted callback settles.
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal(wideCheckDue(root).length, 500, 'only the unprocessed half remains');
      now = new Date(+now + periodMs);
      tick(); await resumed;
      // The callback reports its result before the enclosing after-work lock is released.
      await new Promise<void>(resolve => setImmediate(resolve));
      const closed = readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(row => row.status === 'verified');
      assert.equal(wideCheckDue(root).length, 0);
      assert.equal(closed.length, 1000);
      assert.equal(new Set(closed.map(row => row.pr)).size, 1000, 'each row is counted once');

      // Drive the live callback as well: its external Git device blocks synchronously, not an async test double.
      const bin = join(ctx.universeRoot, 'fake-bin'), marker = join(ctx.universeRoot, 'git-started');
      mkdirSync(bin, { recursive: true });
      // The worker uses the same 1,000 rows and the same state root as the scheduled checks.
      writeFileSync(file, initial.replaceAll('2026-12-01T00:00:00.000Z', new Date().toISOString()));
      const fakeGit = join(bin, 'git');
      writeFileSync(fakeGit, `#!/bin/sh\nif [ ! -e "$SIM_GIT_STARTED" ]; then\n  : > "$SIM_GIT_STARTED"\n  # Wait for the simulated scheduler to run while this external command is blocked.\n  # source: docs/conductor/SIMKIT.md\n  sleep 2\nfi\nexit 1\n`);
      chmodSync(fakeGit, 0o755);
      const oldPath = process.env.PATH, oldMarker = process.env.SIM_GIT_STARTED;
      process.env.PATH = `${bin}:${oldPath ?? ''}`; process.env.SIM_GIT_STARTED = marker;
      let liveFinished = false, work!: Promise<string>, liveError = '';
      verifier.onMainChecked = (checkedHead, run) => {
        const pending = afterMainWideCheck(root, ctx.universeRoot, checkedHead, run);
        work = pending.then(() => { liveFinished = true; return ''; }, error => { liveFinished = true; return String(error); });
        return pending;
      };
      const watcher = watch(ctx.universeRoot);
      const seen = new Promise<void>(resolve => watcher.on('change', () => { if (existsSync(marker)) resolve(); }));
      try {
        now = new Date(+now + periodMs); tick();
        await seen;
        assert.equal(liveFinished, false, 'live synchronous Git must not block the scheduler');
        assert.equal(existsSync(join(root, 'land-rail', 'main-verify.lock')), false, 'live after-work starts after main lock release');
        now = new Date(+now + periodMs); tick(); await fifth;
        assert.equal(checks, 5, 'the next scheduled check starts while live Git is blocked');
        assert.equal(liveFinished, false, 'the check must finish before blocked Git returns');
      } finally {
        watcher.close();
        if (oldPath === undefined) delete process.env.PATH; else process.env.PATH = oldPath;
        if (oldMarker === undefined) delete process.env.SIM_GIT_STARTED; else process.env.SIM_GIT_STARTED = oldMarker;
        if (work) liveError = await work;
      }
      assert.match(liveError, /could not read git log/, 'a failed Git read must not become success');
      assert.equal(wideCheckDue(root).length, 1000, 'failed Git reads leave all rows waiting');
      ctx.recorder.event('main-afterwork', { checks, remainingAfterCut: 500, verified: closed.length });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error));
    } finally { release(); await stop(); }
  },
}];
