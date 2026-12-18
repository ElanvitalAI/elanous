import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, symlinkSync, unlinkSync, rmSync } from 'node:fs';
import { dirname, join, win32 } from 'node:path';
import { gitAt } from '../../../git-fs/smart-run.js';
import { loadReceiptIdentityPolicy, ownIdentity } from '../../../kit/receipt-identity/index.js';
import { appendLedger, type PrInfo } from '../../../land-graph/land-graph.js';
import { createLiveReviewHold } from '../../../land-graph/review-hold.js';
import { winStore } from '../../../land-graph/win-real-machine.js';
import { pendingWindows, runOnce, runnerJournal, runnerPolicy } from '../../../land-graph/win-receipt-runner.js';
import type { SimWorldScenario } from '../types.js';

export const isMainArchive = (arg: string) => win32.basename(arg) === 'main.tar';

export async function exerciseRunner(root: string, junitCount?: (script: string, file: string) => number): Promise<{ cleanups: number; transfers: number; locked: boolean }> {
  const repo = join(root, 'repository');
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid',
    '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' }).trim();
  function put(file: string, value: string) {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    // ps1-encoding: not-ps1 seed Git repository with source and fixture data
    writeFileSync(join(repo, file), value);
  }
  git('init', '-q');
  put('src/ux-sim/simkit/run.ts', 'export {}');
  git('add', '.');
  git('commit', '-qm', 'base');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const file = 'src/platform/win-device.ts';
  put(file, 'export const device = true;');
  put('src/platform/win-device.test.ts', 'test');
  put('src/platform/other.test.ts', 'sibling');
  put('src/platform/win-scene-only.ts', 'export {}');
  put('src/platform/win-unpaired.ts', 'export {}');
  const extra = Array.from({ length: runnerPolicy().tests_per_pr_max }, (_, i) => 'src/platform/win-extra-' + i);
  for (const name of extra) {
    put(name + '.ts', 'export {}');
    put(name + '.test.ts', 'test');
  }
  put('node_modules/ignore', 'excluded');
  put('assets/ignore', 'excluded');
  put('src/ux-sim/sim-world/desktop/device.ts', "import { device } from '../../../platform/win-device.js'; import '../../../platform/win-scene-only.js';");
  put('src/ux-sim/worlds/packs/desktop/device.yaml', 'scenarios: [{id: DEVICE, module: src/ux-sim/sim-world/desktop/device.ts}]');
  git('add', '-f', '.');
  git('commit', '-qm', 'native');
  const head = git('rev-parse', 'HEAD');
  put(file, 'dirty');
  const patch = (h: string) => {
    const id = ownIdentity(gitAt(repo), h, loadReceiptIdentityPolicy());
    return id.ok ? id.patchId : null;
  };
  let clock = Date.parse('2026-12-15T13:25:00Z');
  const gate = createLiveReviewHold({ stateRoot: root, configRoot: root, accept: () => true, postLand: () => true,
    nowIso: () => new Date(clock).toISOString(), winPatchId: patch,
    carries: () => ({ same: false, unmeasured: false, reason: 'fixture' }) });
  const store = winStore(root, patch);
  const open: PrInfo[] = [];
  function hold(number: number) {
    const pr: PrInfo = { number, head, files: [file], title: 'native', author: 'OP', base: 'main', draft: false, state: 'OPEN' };
    open.unshift(pr);
    const admission = gate.admission(pr, null, null);
    assert.deepEqual(admission, { admit: false, cls: 'held', why: 'win-real-machine-missing' });
    appendLedger(root, { pr: number, head, at: new Date(clock++).toISOString(), mode: 'live', event: 'decision',
      action: 'hold', why: admission.why });
    return pr;
  }
  assert.equal(pendingWindows(root).size, 0);
  const first = hold(101);
  assert.equal(pendingWindows(root).size, 1);
  first.files.push('src/platform/win-scene-only.ts');
  const second = hold(102);
  const policy = runnerPolicy();
  let mode = 'pass';
  let cleanups = 0;
  let transfers = 0;
  let runnerScript = '';
  const locks: Promise<{ reason: string }>[] = [];
  const shared = join(root, 'shared_modules');
  const sourceDir = join(root, 'source');
  mkdirSync(shared);
  // ps1-encoding: not-ps1 shared directory sentinel
  writeFileSync(join(shared, 'marker'), 'preserved');
  const mainSha = git('rev-parse', 'origin/main');
  const alias = head.slice(0, 12);
  const args: Parameters<typeof runOnce>[0] = {
    root, repo, store, open: () => open, now: () => clock,
    hosts: () => [{ host: alias, tags: ['os:windows', 'role:win-test'], roles: [], hq: false, paid: false,
      paidApproved: false, health: mode === 'absent' ? 'reserved' : 'healthy' }],
    remote(cmd, argv) {
      const body = Buffer.from(argv.at(-1)!, 'base64').toString('utf16le');
      if (cmd === 'scp') {
        transfers++;
        locks.push(runOnce(args));   // async runOnce takes its lock before the first await: a nested call answers «locked» at once
        const archive = argv.at(-3)!;
        const source = execFileSync('tar', ['-xOf', archive, file], { encoding: 'utf8' });
        assert.equal(source, 'export const device = true;');
        const entries = execFileSync('tar', ['-tf', archive], { encoding: 'utf8' });
        assert(!entries.includes('assets/ignore') && !entries.includes('node_modules/ignore'));
        assert.equal(argv.some(isMainArchive), transfers === 1);
        const script = readFileSync(argv.at(-2)!, 'utf8');
        runnerScript = script;
        assert(script.includes('./src/platform/win-device.test.ts') && !script.includes('./src/platform/other.test.ts'));
        assert(script.includes('desktop/DEVICE') && script.includes('Junction') && script.includes(policy.bun_exe));
        assert(script.includes('--reporter=junit') && script.includes('--reporter-outfile=$xml'));
        assert(script.includes('Test-Path -LiteralPath $xml') && script.includes('Get-Content -LiteralPath $output'));
        assert(!script.includes('[regex]') && script.includes('@tests *> $null'));
        assert(script.includes('testsuite[@file]') && script.includes('.//testcase[not(skipped)]') && script.includes('//failure | //error') && script.includes('$r.byFile[$file]'));
        assert(script.includes('scene.mjs') && !script.includes('bin/elanous.mjs'));
        assert.equal(script.includes(mainSha), transfers === 1);
        for (const key of ['HOME','USERPROFILE','APPDATA','LOCALAPPDATA','CODEX_HOME','TEMP','TMP']) assert(script.includes("'" + key + "'"));
        mkdirSync(sourceDir);
        symlinkSync(shared, join(sourceDir, 'node_modules'), 'junction');
      } else if (body.includes('.runner-sha')) {
        assert([policy.shared_modules, policy.bun_exe, policy.main_root].every(path => body.includes(path)));
        return { status: 0, stdout: mode.startsWith('missing:') ? mode.split(':')[1]! : transfers ? mainSha : '' };
      } else if (body.includes('Remove-Item')) {
        const unlink = body.indexOf('[IO.Directory]::Delete(');
        assert(unlink >= 0 && unlink < body.indexOf('Remove-Item') && !body.includes(policy.shared_modules));
        unlinkSync(join(sourceDir, 'node_modules'));
        rmSync(sourceDir, { recursive: true });
        cleanups++;
      }
      else if (body.includes('run.ps1')) {
        if (mode === 'ssh') return { status: 255, stdout: 'secret username' };
        if (mode === 'timeout') return { status: null, stdout: 'secret username', error: Object.assign(new Error(), { code: 'ETIMEDOUT' }) };
        if (mode === 'mixed-skip') return { status: 0, stdout: JSON.stringify({
          pass: 1, fail: 0, green: 1, red: 0,
          byFile: { 'src/platform/win-device.test.ts': 1, 'src/platform/win-extra-0.test.ts': junitCount?.(runnerScript, 'src/platform/win-extra-0.test.ts') ?? 0 },
        }) };
        const pass = mode === 'pass' && junitCount ? junitCount(runnerScript, 'src/platform/win-device.test.ts') : 3;
        return { status: 0, stdout: JSON.stringify({
          byFile: { 'src/platform/win-device.test.ts': mode === 'fail' ? 4 : pass },
          pass, fail: mode === 'fail' ? 1 : 0, green: 1, red: 0, log: 'secret username',
        }) };
      }
      return { status: 0, stdout: '' };
    },
  };
  const mixed = hold(104);
  mixed.files = [file, 'src/platform/win-unpaired.ts'];
  const large = hold(105);
  large.files = [file, ...extra.map(name => name + '.ts')];
  for (const [pr, expected] of [[104, 'uncovered:1'], [105, 'over-cap:' + (extra.length + 2)]] as const) {
    const row = await runOnce({ ...args, pr });
    assert.equal(row.reason, expected);
    assert('handoff' in row && row.handoff);
    assert.equal(store.show(pr).length, 0);
    assert.equal((await runOnce({ ...args, pr })).reason, 'idle');
  }
  assert.equal(transfers, 0);
  const unprepared = hold(106);
  for (const key of ['shared_modules', 'main_root', 'bun_exe']) {
    mode = 'missing:' + key;
    assert.equal((await runOnce({ ...args, pr: unprepared.number })).reason, 'host-not-prepared:' + key);
    assert.equal((await runOnce({ ...args, pr: unprepared.number })).reason, 'idle');
    clock += policy.backoff_sec * 1000;
  }
  assert.equal(store.show(106).length, 0);
  assert.equal(transfers, 0);
  mode = 'pass';
  const pass = await runOnce(args);
  assert.equal(pass.reason, 'pass');
  assert.equal((await locks[0])?.reason, 'locked');
  assert.equal(store.show(101)[0]?.result, 'pass');
  assert.equal(gate.admission(first, null, null).admit, true);
  assert.equal((await runOnce({ ...args, pr: 101 })).reason, 'idle');
  assert.equal(transfers, 1);
  mode = 'fail';
  assert.equal((await runOnce(args)).reason, 'fail');
  assert.equal(store.show(102)[0]?.result, 'fail');
  assert.deepEqual(gate.admission(second, null, null), { admit: false, cls: 'held', why: 'win-real-machine-fail' });
  hold(103);
  mode = 'absent';
  assert.equal((await runOnce(args)).reason, 'no-host');
  assert.equal((await runOnce(args)).reason, 'idle');
  for (mode of ['ssh', 'timeout']) {
    clock += policy.backoff_sec * 1000;
    assert.equal((await runOnce(args)).reason, mode);
  }
  clock += policy.backoff_sec * 1000;
  assert.equal((await runOnce(args)).reason, 'idle');
  const partial = hold(107);
  partial.files.push('src/platform/win-extra-0.ts');
  mode = 'mixed-skip';
  const skipped = await runOnce({ ...args, pr: partial.number });
  assert.equal(skipped.reason, 'uncovered:1');
  assert('handoff' in skipped && skipped.handoff);
  assert.equal(store.show(107).length, 0);
  assert(runnerScript.includes('./src/platform/win-extra-0.test.ts'));
  const source = runnerScript.match(/\$source = '([^']+)\/source'/)?.[1];
  const xml = runnerScript.match(/\$xml = '([^']+)\/junit.xml'/)?.[1];
  assert(source && xml && xml.startsWith(policy.remote_root + '/') && xml !== source && !xml.startsWith(source + '/'));
  assert(runnerScript.includes('Get-FileHash -LiteralPath $xml') && runnerScript.includes('Get-FileHash -InputStream $stream -Algorithm SHA256).Hash -ne $hash'));
  assert.equal(cleanups, 5);
  assert.equal(readFileSync(join(shared, 'marker'), 'utf8'), 'preserved');
  assert.equal(store.show(103).length, 0);
  const journal = readFileSync(runnerJournal(root), 'utf8');
  assert(journal.includes('실기 불가 · OP waive 필요') && journal.includes('no-host'));
  assert(!['secret', 'username'].some(s => (journal + JSON.stringify([pass, store.show(101), store.show(102)])).includes(s)));
  assert(!journal.includes('"host"') && !JSON.stringify(store.show(101)).includes('"' + alias + '"'));
  return { cleanups, transfers, locked: (await Promise.all(locks)).every(r => r.reason === 'locked') };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-WIN-RECEIPT-AUTO-RUNNER-PROOF',
  title: 'Windows receipt runner releases only measured passes',
  async run(ctx) {
    ctx.recorder.event('land.win-receipt-runner', await exerciseRunner(ctx.universeRoot));
    return { ok: true };
  },
}];
