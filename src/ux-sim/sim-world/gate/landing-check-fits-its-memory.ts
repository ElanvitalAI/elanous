import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { cheapResult, cheapScript, cheapUnmeasured } from '../../../kit/gate-desk/cheap-check.js';
import { dispatchOnce, finish, launchKey, submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { decodeRemoteRun } from '../../../self-implement/gate-remote.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LANDING-CHECK-FITS-ITS-MEMORY',
  title: 'Pre-landing check fits its memory, reuses red main baseline, and recovers on second try',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, `landing-${ctx.seed}-`)), repo = join(root, 'repo'), bin = join(root, 'bin'), log = join(root, 'calls');
    try {
    mkdirSync(repo, { recursive: true }); mkdirSync(bin, { recursive: true });
    const git = (...args: string[]) => {
      const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`git ${args[0]}: ${r.stderr}`);
      return r.stdout.trim();
    };
    const put = (path: string, data: string) => writeFileSync(join(repo, path), data);
    git('init', '-qb', 'main'); git('config', 'user.name', 'SimKit'); git('config', 'user.email', 'sim@example.invalid');
    put('value.ts', 'export const value = 1;\n');
    for (let i = 0; i < 10; i++) put(`ratchet-${i}.test.ts`, "import {test,expect} from 'bun:test'; import {value} from './value'; test('passes',()=>expect(value).toBeGreaterThan(0));\n");
    mkdirSync(join(repo, 'scripts')); put('scripts/ci-isolation-hardcode-gate.ts', "console.log('[isolation-gate] PASS');\n");
    git('add', '.'); git('commit', '-qm', 'main'); const main = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', main);
    put('value.ts', 'export const value = 2;\n');
    put('ratchet-new.test.ts', "import {test,expect} from 'bun:test'; test('new passes',()=>expect(2).toBe(2));\n");
    git('add', '.'); git('commit', '-qm', 'head'); const head = git('rev-parse', 'HEAD');
    const bun = process.execPath;
    const wrapper = join(bin, 'bun');
    writeFileSync(wrapper, [
      '#!/bin/sh',
      `sha=$(git rev-parse --short=12 HEAD 2>/dev/null || echo unknown)`,
      `printf '%s|%s\\n' "$sha" "$*" >> '${log}'`,
      `case "$*" in`,
      `  *--reporter=junit*) if [ -f '${root}/crash' ]; then exit 99; fi;;`,
      `  *--coverage*) if [ -f '${root}/coverage-crash' ]; then exit 99; fi; if [ -f '${root}/coverage-oom' ]; then rm -f '${root}/coverage-oom'; kill -KILL $PPID 2>/dev/null; exit 137; fi;;`,
      `esac`,
      `exec '${bun}' "$@"`,
    ].join('\n') + '\n');
    chmodSync(wrapper, 0o755);
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, ELANOUS_CHEAP_BASELINE_CACHE: join(root, 'baseline-cache') };
    const policy = { tests: ['ratchet-*.test.ts'], timeoutSec: 60, perTestTimeoutSec: 60 };

    // C1 + E2: bounded groups including new PR ratchet, same totals
    const r = spawnSync(bun, ['-e', cheapScript({ head, main }, policy)], { cwd: repo, env, encoding: 'utf8', timeout: 60000 });
    const calls = readFileSync(log, 'utf8').split('\n').filter(line => line.includes('--reporter=junit'));
    const files = calls.map(line => line.match(/\.\/ratchet-[^ ]+\.test\.ts/g) ?? []);
    const coverageCalls = readFileSync(log, 'utf8').split('\n').filter(line => line.includes('--coverage-reporter=lcov'));
    const coverageSizes = coverageCalls.map(line => (line.match(/\.\/ratchet-[^ ]+\.test\.ts/g) ?? []).length);
    let receipt: { failures?: string[]; changedLines?: unknown } = {};
    try { receipt = JSON.parse(r.stdout.trim().split('\n').at(-1) ?? ''); } catch {}
    // Compare the split receipt with one independent, unsplit run of this fixture.
    // This is fixture parity only; it does not measure today's ratchets or peak memory.
    const singleCoverage = join(root, 'single-coverage');
    try {
      const single = spawnSync(bun, ['test', '--coverage', '--coverage-reporter=lcov', '--coverage-dir', singleCoverage,
        ...Array.from({ length: 10 }, (_, i) => `./ratchet-${i}.test.ts`), './ratchet-new.test.ts'],
      { cwd: repo, env, encoding: 'utf8', timeout: 60000 });
      const lcov = readFileSync(join(singleCoverage, 'lcov.info'), 'utf8');
      const valueRecord = lcov.split('end_of_record').find(record => /^SF:.*value\.ts$/m.test(record)) ?? '';
      const line = /^DA:1,(\d+)/m.exec(valueRecord);
      const singleTotals = { covered: line && Number(line[1]) > 0 ? 1 : 0, total: line ? 1 : 0, percent: line && Number(line[1]) > 0 ? 100 : 0 };
      ctx.recorder.event('gate.single-fixture-parity', { singleRc: single.status, splitRc: r.status, singleTotals, splitTotals: receipt.changedLines });
      if (single.status !== 0 || r.status !== 0 || JSON.stringify(receipt.failures) !== '[]'
        || JSON.stringify(singleTotals) !== '{"covered":1,"total":1,"percent":100}'
        || JSON.stringify(receipt.changedLines) !== JSON.stringify(singleTotals)
        || files.length !== 11 || files.some(row => row.length !== 1)) {
        return simWorldFailure('single fixture run and split run disagree', JSON.stringify({ singleRc: single.status, splitRc: r.status, singleTotals, splitTotals: receipt.changedLines, groups: files.map(row => row.length) }));
      }
    } finally { rmSync(singleCoverage, { recursive: true, force: true }); }
    ctx.recorder.event('gate.fixed-groups', { groups: files.map(row => row.length), newRatchetRuns: files.flat().filter(f => f === './ratchet-new.test.ts').length, rc: r.status });
    if (r.status !== 0 || JSON.stringify(receipt.failures) !== '[]') return simWorldFailure('fixed checks did not pass', `${r.status}: ${r.stderr.slice(-500)}`);
    if (files.length !== 11 || files.some(row => row.length !== 1)) return simWorldFailure('fixed ratchets must each run in a fresh process', JSON.stringify(files.map(row => row.length)));
    if (files.flat().filter(f => f === './ratchet-new.test.ts').length !== 1) return simWorldFailure('new ratchet was not measured once', JSON.stringify(files));
    if (coverageSizes.length !== 11 || coverageSizes.some(size => size !== 1)) return simWorldFailure('coverage ratchets must each run in a fresh process', JSON.stringify(coverageSizes));
    if (JSON.stringify(receipt.changedLines) !== '{"covered":1,"total":1,"percent":100}') return simWorldFailure('coverage totals changed', JSON.stringify(receipt.changedLines));

    // Coverage failure stays advisory
    git('checkout', '-q', '--detach', head);
    writeFileSync(join(root, 'coverage-crash'), '1');
    const partial = spawnSync(bun, ['-e', cheapScript({ head, main }, policy)], { cwd: repo, env, encoding: 'utf8', timeout: 60000 });
    let partialReceipt: { changedLines?: unknown } = {};
    try { partialReceipt = JSON.parse(partial.stdout.trim().split('\n').at(-1) ?? ''); } catch {}
    rmSync(join(root, 'coverage-crash'), { force: true });
    if (partial.status !== 0 || partialReceipt.changedLines !== null) return simWorldFailure('failed coverage was presented as measured', `${partial.status}: ${JSON.stringify(partialReceipt)}`);

    // E1: crashed split group is never green
    git('checkout', '-q', '--detach', head);
    writeFileSync(join(root, 'crash'), '1');
    const crashed = spawnSync(bun, ['-e', cheapScript({ head, main }, policy)], { cwd: repo, env, encoding: 'utf8', timeout: 60000 });
    rmSync(join(root, 'crash'), { force: true });
    ctx.recorder.event('gate.fixed-crash', { rc: crashed.status, output: crashed.stdout.trim() });
    if (crashed.status === 0 || crashed.status === null || crashed.stdout.includes('"failures":[]')) return simWorldFailure('crashed group became green', `${crashed.status}: ${crashed.stdout}`);

    // C3: step passing memory limit is named with its size, and head gets a verdict on the second try
    git('checkout', '-q', '--detach', head);
    const deskRoot = join(root, 'desk'), store = liveDeskStore(deskRoot), kinds = loadJobKinds();
    const kind = kinds.kinds.get('cheap-check')!;
    const key = launchKey(kind, { pr: '42', head, main });
    const job1 = submit(store, kinds, { kind: 'cheap-check', by: 'land-train', params: { pr: '42', head, main } }, 1_700_000_000_000).job;
    const deskDeps = (nowMs: number) => ({ rosterRoot: deskRoot, alive: () => true, kill: () => {}, room: () => [{ host: 'sim-host', free: 2 }], launch: () => 1234, runnerHost: 'sim-host', nowMs });
    dispatchOnce(store, kinds, deskDeps(1_700_000_001_000));
    writeFileSync(join(root, 'coverage-oom'), '1');
    const oomRun = spawnSync('sh', ['-c', `"$1" -e "$2"; rc=$?; if [ "$rc" -ge 128 ]; then printf '\\nCHECK_BOX_MEMORY over 24 GB\\n' >&2; exit 125; fi; exit "$rc"`, 'box', bun, cheapScript(job1.params, policy)], { cwd: repo, env, encoding: 'utf8', timeout: 60000 });
    const decoded = decodeRemoteRun({ rc: oomRun.status, stdout: oomRun.stdout, stderr: oomRun.stderr }, head, 'sim-host', 100);
    if (decoded.kind !== 'infra' || decoded.reason !== 'memory: coverage over 24 GB') {
      return simWorldFailure('memory-exceeded step and size were not named', JSON.stringify(decoded));
    }
    const unmeasured = cheapUnmeasured(decoded.reason);
    finish(store, key, job1.attempt, { ...unmeasured, rc: null, failed: true }, 1_700_000_002_000);
    const rep = dispatchOnce(store, kinds, deskDeps(1_700_000_003_000));
    const job2 = store.read(key)!;
    if (job2.attempt !== 2 || job2.params.skip_coverage !== '1') {
      return simWorldFailure('second try did not adapt for memory-exceeded step', JSON.stringify({ attempt: job2.attempt, params: job2.params, rep }));
    }
    git('checkout', '-q', '--detach', head);
    const try2 = spawnSync(bun, ['-e', cheapScript(job2.params, policy)], { cwd: repo, env, encoding: 'utf8', timeout: 60000 });
    const outcome2 = cheapResult(job2, try2.status ?? 1, try2.stdout, try2.stderr);
    const rc2 = 'rc' in outcome2 ? outcome2.rc : null;
    ctx.recorder.event('gate.memory-second-try', { reason: decoded.reason, attempt: job2.attempt, rc: rc2 });
    if (rc2 !== 0) return simWorldFailure('second try did not reach a verdict', JSON.stringify(outcome2));

    // C2 + E3: while main is red, 10 checks (2 concurrent + 8 sequential) use one measured answer for main
    git('checkout', '-q', '-B', 'red-main', main);
    put('ratchet-0.test.ts', "import {test,expect} from 'bun:test'; test('red on main',()=>expect(1).toBe(2));\n");
    git('add', 'ratchet-0.test.ts'); git('commit', '-qm', 'red main');
    const redMain = git('rev-parse', 'HEAD');
    const redMainShort = redMain.slice(0, 12);
    const prHeads: string[] = [];
    for (let i = 0; i < 10; i++) {
      git('checkout', '-q', '--detach', redMain);
      put('value.ts', `export const value = ${i + 10};\n`);
      if (i === 9) put('ratchet-9.test.ts', "import {test,expect} from 'bun:test'; test('pr9 own red',()=>expect(1).toBe(3));\n");
      git('add', '.'); git('commit', '-qm', `pr-${i}`);
      prHeads.push(git('rev-parse', 'HEAD'));
    }
    const runCheckInClone = (idx: number, prHead: string) => new Promise<{ idx: number; rc: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const clone = join(root, `clone-${idx}`);
      const cl = spawnSync('git', ['clone', '-q', repo, clone], { encoding: 'utf8' });
      if (cl.status !== 0) return reject(new Error(`clone ${idx}: ${cl.stderr}`));
      spawnSync('git', ['update-ref', 'refs/remotes/origin/main', redMain], { cwd: clone });
      spawnSync('git', ['checkout', '-q', '--detach', prHead], { cwd: clone });
      const child = spawn(bun, ['-e', cheapScript({ head: prHead, main: redMain }, policy)], { cwd: clone, env, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '', stderr = '';
      child.stdout.on('data', d => { stdout += d; });
      child.stderr.on('data', d => { stderr += d; });
      child.on('error', reject);
      child.on('close', rc => resolve({ idx, rc, stdout, stderr }));
    });
    writeFileSync(log, '');
    const concurrent = await Promise.all([runCheckInClone(0, prHeads[0]!), runCheckInClone(1, prHeads[1]!)]);
    const sequential = [];
    for (let i = 2; i < 10; i++) sequential.push(await runCheckInClone(i, prHeads[i]!));
    const all10 = [...concurrent, ...sequential];
    for (const res of all10) {
      const wantRc = res.idx === 9 ? 1 : 0;
      if (res.rc !== wantRc) return simWorldFailure(`red-main check ${res.idx} wrong verdict`, `rc=${res.rc} want=${wantRc} stderr=${res.stderr.slice(-400)}`);
    }
    const mainLogLines = readFileSync(log, 'utf8').split('\n').filter(l => l.startsWith(`${redMainShort}|`));
    const mainRedRuns = mainLogLines.filter(l => l.includes('--reporter=junit') && l.includes('ratchet-0.test.ts'));
    const mainIsoRuns = mainLogLines.filter(l => l.includes('ci-isolation-hardcode-gate.ts'));
    ctx.recorder.event('gate.red-main-shared', { checks: all10.length, mainRedRuns: mainRedRuns.length, mainIsoRuns: mainIsoRuns.length });
    if (mainRedRuns.length !== 1 || mainIsoRuns.length !== 1) {
      return simWorldFailure('red main was measured more than once', JSON.stringify({ mainRedRuns: mainRedRuns.length, mainIsoRuns: mainIsoRuns.length }));
    }
    return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
