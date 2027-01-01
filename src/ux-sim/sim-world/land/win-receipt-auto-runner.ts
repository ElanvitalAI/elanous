import { strict as assert } from 'node:assert';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt } from '../../../git-fs/smart-run.js';
import { loadReceiptIdentityPolicy, ownIdentity } from '../../../kit/receipt-identity/index.js';
import { appendLedger, type PrInfo } from '../../../land-graph/land-graph.js';
import { createLiveReviewHold, loadReviewHoldPolicy } from '../../../land-graph/review-hold.js';
import { SCENE_ABSENCE_WINDOW } from '../scene-absence-window.js';

// The scene's clock lies inside an absence delegation; it states that window itself (scenes read no wall-clock window).
const sceneWindowPolicy = () => ({ ...loadReviewHoldPolicy(), absenceDelegation: SCENE_ABSENCE_WINDOW });
import { winStore } from '../../../land-graph/win-real-machine.js';
import { pendingWindows, runOnce, runnerJournal, runnerPolicy } from '../../../land-graph/win-receipt-runner.js';
import type { SimWorldScenario } from '../types.js';
import { fakeRunnerRemote, isMainArchive } from './win-receipt-auto-runner-remote.js';
import { seedRunnerRepo } from './win-receipt-auto-runner-repo.js';

export { isMainArchive };

export async function exerciseRunner(root: string, junitCount?: (script: string, file: string) => number): Promise<{ cleanups: number; transfers: number; locked: boolean }> {
  const { repo, file, extra, head, mainSha } = seedRunnerRepo(root);
  assert.equal(readFileSync(join(repo, file), 'utf8'), 'dirty');
  const patch = (h: string) => {
    const id = ownIdentity(gitAt(repo), h, loadReceiptIdentityPolicy());
    return id.ok ? id.patchId : null;
  };
  let clock = Date.parse('2026-12-15T13:25:00Z');
  const gate = createLiveReviewHold({ policy: sceneWindowPolicy, stateRoot: root, configRoot: root, accept: () => true, postLand: () => true,
    nowIso: () => new Date(clock).toISOString(), winPatchId: patch,
    carries: () => ({ same: false, unmeasured: false, reason: 'fixture' }) });
  const store = winStore(root, patch);
  const open: PrInfo[] = [];
  function hold(number: number) {
    const pr: PrInfo = { number, head, files: [file], title: 'native', author: 'OP', base: 'main', draft: false, state: 'OPEN' };
    open.unshift(pr);
    const admission = gate.admission(pr, null, null);
    assert.equal(admission.admit, true);
    assert.equal(store.decide(pr), 'missing');
    appendLedger(root, { pr: number, head, at: new Date(clock++).toISOString(), mode: 'live', event: 'decision',
      action: 'hold', why: 'win-real-machine-missing' });
    return pr;
  }
  assert.equal(pendingWindows(root).size, 0);
  const first = hold(101);
  assert.equal(pendingWindows(root).size, 1);
  first.files.push('src/platform/win-scene-only.ts');
  const second = hold(102);
  const policy = runnerPolicy();
  const alias = head.slice(0, 12);
  const remote = fakeRunnerRemote(root, file, mainSha, () => args, junitCount);
  const host = () => [{ host: alias, tags: ['os:windows', 'role:win-test'], roles: [], hq: false, paid: false,
    paidApproved: false, health: remote.hostHealth() }];
  const args: Parameters<typeof runOnce>[0] = {
    root, repo, store, open: () => open, now: () => clock, hosts: host,
    remote: (cmd, argv) => remote.remote(cmd, argv),
  };
  const mixed = hold(104);
  mixed.files = [file, 'src/platform/win-unpaired.ts'];
  const large = hold(105);
  large.files = [file, ...extra.map(name => name + '.ts')];
  remote.setMode('absent');
  const waits: unknown[] = [];
  for (const pr of [mixed.number, large.number]) {
    const wait = await runOnce({ ...args, pr });
    waits.push([wait.reason, 'handoff' in wait]);
  }
  assert.deepEqual([waits, existsSync(runnerJournal(root))], [[['no-host', false], ['no-host', false]], false]);
  remote.setMode('pass');
  for (const [pr, expected] of [[104, 'uncovered:1'], [105, 'over-cap:' + (extra.length + 2)]] as const) {
    const row = await runOnce({ ...args, pr });
    assert.equal(row.reason, expected);
    assert('handoff' in row && row.handoff);
    assert.equal(store.show(pr).length, 0);
    assert.equal((await runOnce({ ...args, pr })).reason, 'idle');
  }
  assert.equal(remote.counts().transfers, 0);
  const unprepared = hold(106);
  for (const key of ['shared_modules', 'main_root', 'bun_exe']) {
    remote.setMode('missing:' + key);
    assert.equal((await runOnce({ ...args, pr: unprepared.number })).reason, 'host-not-prepared:' + key);
    assert.equal((await runOnce({ ...args, pr: unprepared.number })).reason, 'idle');
    clock += policy.backoff_sec * 1000;
  }
  assert.equal(store.show(106).length, 0);
  assert.equal(remote.counts().transfers, 0);
  remote.setMode('pass');
  const pass = await runOnce(args);
  assert.equal(pass.reason, 'pass');
  assert.equal((await remote.locks()[0])?.reason, 'locked');
  assert.equal(store.show(101)[0]?.result, 'pass');
  assert.equal(gate.admission(first, null, null).admit, true);
  assert.equal(store.decide(first), 'receipt-pass');
  assert.equal((await runOnce({ ...args, pr: 101 })).reason, 'idle');
  assert.equal(remote.counts().transfers, 1);
  remote.setMode('fail');
  assert.equal((await runOnce(args)).reason, 'fail');
  assert.equal(store.show(102)[0]?.result, 'fail');
  assert.equal(gate.admission(second, null, null).admit, true);
  assert.equal(store.decide(second), 'receipt-fail');
  hold(103);
  remote.setMode('absent');
  // WIN-REAL-MACHINE-STANDING-EXECUTOR: no host is a wait — no attempt, no backoff, no handoff, the queue age reported
  const waited = await runOnce(args);
  assert.equal(waited.reason, 'no-host');
  assert('queued' in waited && typeof waited.queued === 'number' && waited.queued >= 1 &&
    'oldestAgeMin' in waited && typeof waited.oldestAgeMin === 'number' && waited.oldestAgeMin >= 0);
  assert.equal((await runOnce(args)).reason, 'no-host');
  for (const mode of ['ssh', 'timeout', 'timeout']) {
    remote.setMode(mode);
    assert.equal((await runOnce(args)).reason, mode);
    clock += policy.backoff_sec * 1000;
  }
  assert.equal((await runOnce(args)).reason, 'idle');
  const partial = hold(107);
  partial.files.push('src/platform/win-extra-0.ts');
  remote.setMode('mixed-skip');
  const skipped = await runOnce({ ...args, pr: partial.number });
  assert.equal(skipped.reason, 'uncovered:1');
  assert('handoff' in skipped && skipped.handoff);
  assert.equal(store.show(107).length, 0);
  const runnerScript = remote.script();
  assert(runnerScript.includes('./src/platform/win-extra-0.test.ts'));
  const source = runnerScript.match(/\$source = '([^']+)\/source'/)?.[1];
  const xml = runnerScript.match(/\$xml = '([^']+)\/junit.xml'/)?.[1];
  assert(source && xml && xml.startsWith(policy.remote_root + '/') && xml !== source && !xml.startsWith(source + '/'));
  assert(runnerScript.includes('Get-FileHash -LiteralPath $xml') && runnerScript.includes('Get-FileHash -InputStream $stream -Algorithm SHA256).Hash -ne $hash'));
  const { cleanups, transfers } = remote.counts();
  assert.equal(cleanups, 6);
  assert.equal(remote.marker(), 'preserved');
  assert.equal(store.show(103).length, 0);
  const journal = readFileSync(runnerJournal(root), 'utf8');
  assert(journal.includes('실기 불가 · OP waive 필요') && !journal.includes('no-host'));
  assert(!['secret', 'username'].some(s => (journal + JSON.stringify([pass, store.show(101), store.show(102)])).includes(s)));
  assert(!journal.includes('"host"') && !JSON.stringify(store.show(101)).includes('"' + alias + '"'));
  return { cleanups, transfers, locked: (await Promise.all(remote.locks())).every(r => r.reason === 'locked') };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-WIN-RECEIPT-AUTO-RUNNER-PROOF',
  title: 'Windows receipt runner releases only measured passes',
  async run(ctx) {
    ctx.recorder.event('land.win-receipt-runner', await exerciseRunner(ctx.universeRoot));
    return { ok: true };
  },
}];
