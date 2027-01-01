import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, finish, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { cheapResult, cheapScript } from '../../../kit/gate-desk/cheap-check.js';
import { ratchetTimeoutEvidence } from '../../../kit/gate-desk/ratchet-timeout.js';
import { buildPregateLightScript, deskRoot, loadPregateRatchet, runJobOnce, runPregateLightJob } from '../../../kit/gate-desk/live.js';
import type { SimWorldScenario } from '../types.js';

const head = 'd'.repeat(40); // not-policy: synthetic SHA for the isolated desk
// The Bun reporter shape described in #55916/#55931, supplied as synthetic input.
const log = 'scripts/ratchets/public-tree-import.test.ts:\n(fail) public tree imports [206000.00ms]\n  ^ this test timed out after 180000ms.\n\n 0 pass\n 1 fail\nRan 1 tests across 1 files.\n';
const bad = 'scripts/ratchets/other.test.ts:\nerror: expect(received).toBe(expected)\nExpected: 2\nReceived: 1\n(fail) real assertion [1.00ms]\n';
const mixed = log.replace(' 1 fail', ' 2 fail').replace('Ran 1 tests across 1 files.', bad + 'Ran 2 tests across 2 files.');
// Run the real generated check in a disposable repository; only its Bun test process is synthetic.
function scriptedCheck(root: string, mixedFailure: boolean, mainToo = false, realHere = false) {
  const repo = join(root, 'repo'), bin = join(root, 'bin'); mkdirSync(join(repo, 'scripts/ratchets'), { recursive: true }); mkdirSync(bin);
  const git = (...args: string[]) => { const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8' }); if (r.status) throw Error(r.stderr); return r.stdout.trim(); };
  git('init', '-q'); git('config', 'user.name', 'simulation'); git('config', 'user.email', 'sim@example.invalid');
  writeFileSync(join(repo, 'scripts/ratchets/public-tree-import.test.ts'), 'export {};\n');
  if (mixedFailure) writeFileSync(join(repo, 'scripts/ratchets/other.test.ts'), 'export {};\n');
  git('add', '.'); git('commit', '-qm', 'base'); const base = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', base);
  writeFileSync(join(repo, 'note.md'), 'change\n'); git('add', '.'); git('commit', '-qm', 'change'); const candidate = git('rev-parse', 'HEAD');
  const files = ['scripts/ratchets/public-tree-import.test.ts', ...(mixedFailure ? ['scripts/ratchets/other.test.ts'] : [])];
  const xml = `<testsuites failures="${files.length}">${files.map((f, i) => `<testsuite file="${f}"><testcase file="${f}" classname="" name="${i ? 'real assertion' : 'public tree imports'}"><failure type="${i ? 'AssertionError' : 'TimeoutError'}" message="${i ? 'assertion' : 'test timed out'}"/></testcase></testsuite>`).join('')}</testsuites>`;
  const realLog = 'scripts/ratchets/public-tree-import.test.ts:\nerror: expect(received).toBe(expected)\nExpected: 2\nReceived: 1\n(fail) public tree imports [1.00ms]\n\n 0 pass\n 1 fail\nRan 1 test across 1 file.\n';
  const realXml = `<testsuites failures="1"><testsuite file="${files[0]}"><testcase file="${files[0]}" classname="" name="public tree imports"><failure message="assertion"/></testcase></testsuite></testsuites>`;
  const fake = `#!/bin/sh\ncase "$1" in test|run) for arg in "$@"; do case "$arg" in --reporter-outfile=*) out=\${arg#*=};; esac; done\n${realHere ? `[ ! -f note.md ] || { cat > "$out" <<'XML'\n${realXml}\nXML\ncat >&2 <<'LOG'\n${realLog}\nLOG\nexit 1; }` : ''}\n${mainToo ? '' : `[ -f note.md ] || { printf '%s' '<testsuites failures="0"><testsuite file="${files[0]}"><testcase file="${files[0]}" classname="" name="public tree imports"/></testsuite></testsuites>' > "$out"; printf '\\n 1 pass\\n 0 fail\\nRan 1 test across 1 file.\\n' >&2; exit 0; }`}\ncat > "$out" <<'XML'\n${xml}\nXML\ncat >&2 <<'LOG'\n${mixedFailure ? mixed : log}\nLOG\nexit 1;; *) echo '[isolation-gate] PASS' >&2; exit 0;; esac\n`;
  writeFileSync(join(bin, 'bun'), fake, { mode: 0o755 });
  // not-policy: 300s runner and 180s test limits reproduce the supplied timeout shape; neither is an operating setting.
  const run = spawnSync(process.execPath, ['-e', cheapScript({ head: candidate, main: base }, { tests: ['scripts/ratchets/*.test.ts'], timeoutSec: 300, perTestTimeoutSec: 180 })], { cwd: repo, encoding: 'utf8', env: { ...process.env, PATH: bin + ':' + process.env.PATH, ELANOUS_CHEAP_BASELINE_CACHE: join(root, 'baseline-cache') } });
  if (!run.stdout.trim()) throw Error('check returned no receipt: ' + run.stderr);
  git('checkout', '-q', '--detach', candidate);
  const light = spawnSync(process.execPath, ['-e', buildPregateLightScript({ tests: ['scripts/ratchets/*.test.ts'], timeoutSec: 300, perTestTimeoutSec: 180 })], { cwd: repo, encoding: 'utf8', env: { ...process.env, PATH: bin + ':' + process.env.PATH, ELANOUS_CHEAP_BASELINE_CACHE: join(root, 'baseline-cache') } });
  const match = /__GATE_DESK_PREGATE_BEGIN__\n([^\n]+)\n__GATE_DESK_PREGATE_END__/.exec(light.stdout);
  if (!match) throw Error('pregate returned no receipt: ' + light.stderr);
  return { run, head: candidate, main: base, row: JSON.parse(run.stdout.trim().split('\n').at(-1)!), light: JSON.parse(match[1]!) };
}
const wrap = (raw: string) => ({ kind: 'done' as const, rc: 1, stderr: '', stdout: '__GATE_DESK_PREGATE_BEGIN__\n' + JSON.stringify({ head, grade: 'L0', focused: [], focusedRaw: '', steps: [{ name: 'ratchet', exit: 1, sec: 206 }], failure: 'ratchet', failureTail: raw, ratchetBaseline: { newRed: ['scripts/ratchets/public-tree-import.test.ts > public tree imports'], baseFailures: [] } }) + '\n__GATE_DESK_PREGATE_END__' });
const scenario = (id: string, title: string, mode: 'again' | 'red' | 'twice' | 'hanging'): SimWorldScenario => ({ id, title, async run(ctx) {
  const root = join(ctx.universeRoot, id); mkdirSync(root, { recursive: true });
  const stateRoot = join(root, 'state'), seatState = join(root, 'seat');
  const kinds = parseJobKinds(readFileSync(join(import.meta.dir, '../../../../graphs/policies/job-kinds.yaml'), 'utf8'));
  let now = Date.parse('2026-12-25T00:00:00Z');
  const store = fileDeskStore(deskRoot(stateRoot), () => now);
  const job = submit(store, kinds, { kind: 'pregate-light', by: 'land-graph-rehome', params: { pr: '55916', head } }, now).job;
  const deps = { runnerHost: 'controller', alive: () => true, kill: () => {}, launch: () => 4242, room: () => [{ host: 'busy', free: 1 }, { host: 'other', free: 1 }] };
  const execute = (raw: string) => runJobOnce(stateRoot, job.key, () => now, { execPregateLight: j => runPregateLightJob(j, { stateRoot, seatState, timeoutMs: 60_000, now: () => now, ratchet: loadPregateRatchet(), ensureCommit: () => ({ ok: true }), runRemote: () => wrap(raw) }) });
  assert.equal(dispatchOnce(store, kinds, { ...deps, nowMs: now }).launched[0]?.host, 'busy');
  const first = execute(mode === 'red' ? mixed : log)!;
  const scripted = scriptedCheck(root, mode === 'red');
  assert.equal(scripted.run.status, 1);
  // A ratchet that runs out of time on main as well is not this PR's: it lands as before, and does not wait for a server fast enough.
  mkdirSync(join(root, 'main-too')); const old = scriptedCheck(join(root, 'main-too'), false, true);
  assert.equal(old.run.status, 0, old.run.stdout); assert.equal(old.light.failure, null);
  if (mode === 'red') { assert(scripted.row.failures.some((f: string) => f.includes('real assertion'))); assert.equal(scripted.light.failure, 'ratchet', JSON.stringify(scripted.light)); }
  else { assert.deepEqual(scripted.row.failures, []); assert.match(scripted.row.timeouts[0], /206s.*180s/); assert.equal(scripted.light.failure, 'ratchet'); assert.match(scripted.light.steps.find((s: { name: string }) => s.name === 'ratchet').timeoutTests[0], /206s.*180s/); }
  const evidence = ratchetTimeoutEvidence(log);
  assert.deepEqual(evidence, ['scripts/ratchets/public-tree-import.test.ts > public tree imports (206s; limit 180s)']);
  if (mode === 'hanging') {
    const realDir = join(root, 'real-bun'); mkdirSync(realDir);
    writeFileSync(join(realDir, 'hanging.test.ts'), "import { test } from 'bun:test'; test('never ends', async () => { await new Promise(() => {}); });\n");
    // not-policy: the short limit exercises Bun's actual timeout reporter in a disposable test.
    const real = spawnSync(process.execPath, ['test', '--timeout', '200', 'hanging.test.ts'], { cwd: realDir, encoding: 'utf8' });
    assert.equal(real.status, 1);
    assert.match(ratchetTimeoutEvidence(real.stderr + '\n' + real.stdout)[0] ?? '', /hanging\.test\.ts > never ends .*limit 0\.2s/);
  }
  const cheapStore = fileDeskStore(join(root, 'cheap-desk'), () => now);
  const cheapJob = submit(cheapStore, kinds, { kind: 'cheap-check', by: 'land-train', params: { pr: '55916', head: scripted.head, main: scripted.main } }, now).job;
  assert.equal(dispatchOnce(cheapStore, kinds, { ...deps, nowMs: now }).launched[0]?.host, 'busy');
  const running = cheapStore.read(cheapJob.key)!;
  const cheap = cheapResult(running, scripted.run.status!, scripted.run.stdout);
  if ('busy' in cheap) throw Error(cheap.busy);
  if (mode === 'red') assert.equal(cheap.rc, 1);
  else { assert.equal(cheap.rc, null); assert.match(cheap.why!, /busy.*public-tree-import.*206s.*180s/); }
  finish(cheapStore, cheapJob.key, running.attempt, cheap, now);
  if (mode !== 'red') {
    assert.equal(dispatchOnce(cheapStore, kinds, { ...deps, nowMs: now + 30_000 }).launched[0]?.host, 'other');
    const retryCheap = cheapStore.read(cheapJob.key)!;
    const same = cheapResult({ ...retryCheap, host: 'busy' }, scripted.run.status!, scripted.run.stdout);
    assert(!('busy' in same)); assert.equal(same.rc, null);
    const differentTest = cheapResult(retryCheap, 1, JSON.stringify({ head: scripted.head, main: scripted.main, failures: [], timeouts: ['scripts/ratchets/other.test.ts > another test (206s; limit 180s)'] }));
    assert(!('busy' in differentTest)); assert.equal(differentTest.rc, null);
    const secondCheap = mode === 'again'
      ? cheapResult(retryCheap, 0, JSON.stringify({ head: scripted.head, main: scripted.main, failures: [] }))
      : cheapResult(retryCheap, scripted.run.status!, scripted.run.stdout);
    assert(!('busy' in secondCheap));
    assert.equal(secondCheap.rc, mode === 'again' ? 0 : 1);
    if (mode !== 'again') assert.match(secondCheap.outTail ?? '', /busy, other/);
    finish(cheapStore, cheapJob.key, retryCheap.attempt, secondCheap, now + 30_000);
    assert.equal(cheapStore.read(cheapJob.key)?.status, 'done');
  }
  if (mode === 'red') {
    mkdirSync(join(root, 'mixed-main'));
    const mixedMain = scriptedCheck(join(root, 'mixed-main'), true, true, true);
    assert.equal(mixedMain.run.status, 1, mixedMain.run.stdout);
    assert(mixedMain.row.failures.length > 0); assert(mixedMain.row.failures.every((f: string) => f === 'scripts/ratchets/public-tree-import.test.ts > public tree imports'));
    assert.equal(first.status, 'done'); assert.equal(first.result?.rc, 1);
    assert.match(readFileSync(first.result!.receiptPath!, 'utf8'), /real assertion/);
    assert.equal(ratchetTimeoutEvidence(mixed).length, 0);
    assert.equal(ratchetTimeoutEvidence('scripts/ratchets/public-tree-import.test.ts:\nAssertionError: bad\n' + log.split('\n').slice(1).join('\n')).length, 0);
    assert.equal(dispatchOnce(store, kinds, { ...deps, nowMs: now + 30_000 }).launched.length, 0);
  } else {
    assert.equal(first.status, 'failed'); assert.match(first.result?.why ?? '', /infra pregate-unmeasured on busy:.*public-tree-import.*206s.*180s/);
    assert.equal(existsSync(join(seatState, 'RES/evidence/PREGATE-RED')), false);
    now += 30_000;
    const retry = dispatchOnce(store, kinds, { ...deps, nowMs: now });
    assert.equal(retry.launched[0]?.host, 'other');
    const sameHost = runPregateLightJob({ ...store.read(job.key)!, host: 'busy' }, { stateRoot, seatState, timeoutMs: 60_000, now: () => now, ratchet: loadPregateRatchet(), ensureCommit: () => ({ ok: true }), runRemote: () => wrap(log) });
    assert(!('busy' in sameHost)); assert.equal(sameHost.rc, null);
    const missingBaseline = runPregateLightJob(store.read(job.key)!, { stateRoot, seatState, timeoutMs: 60_000, now: () => now, ratchet: loadPregateRatchet(), ensureCommit: () => ({ ok: true }), runRemote: () => ({ ...wrap(log), stdout: wrap(log).stdout.replace(',"ratchetBaseline":{"newRed":["scripts/ratchets/public-tree-import.test.ts > public tree imports"],"baseFailures":[]}', '') }) });
    assert(!('busy' in missingBaseline)); assert.equal(missingBaseline.rc, null);
    if (mode === 'again') {
      const green = runJobOnce(stateRoot, job.key, () => now, { execPregateLight: j => runPregateLightJob(j, { stateRoot, seatState, timeoutMs: 60_000, now: () => now, ratchet: loadPregateRatchet(), ensureCommit: () => ({ ok: true }), runRemote: () => ({ kind: 'done', rc: 0, stderr: '', stdout: '__GATE_DESK_PREGATE_BEGIN__\n' + JSON.stringify({ head, grade: 'L0', focused: [], steps: [{ name: 'ratchet', exit: 0, sec: 1 }], failure: null }) + '\n__GATE_DESK_PREGATE_END__' }) }) });
      assert.equal(green?.status, 'done'); assert.equal(green?.result?.rc, 0);
    } else {
      const second = execute(log)!; assert.equal(second.status, 'done'); assert.equal(second.result?.rc, 1);
      assert.match(readFileSync(second.result!.receiptPath!, 'utf8'), /busy, other/);
      assert.equal(existsSync(join(seatState, 'RES/evidence/PREGATE-RED')), true);
    }
  }
  ctx.recorder.event('ratchet.timeout', { id, first: first.status, why: first.result?.why });
  return { ok: true };
} });
export const simWorldScenarios: readonly SimWorldScenario[] = [
  scenario('RATCHET-TIMEOUT-MEASURED-AGAIN', 'A timeout is measured again on another server', 'again'),
  scenario('RATCHET-REAL-RED-STAYS', 'An assertion remains red alongside a timeout', 'red'),
  scenario('RATCHET-TIMEOUT-TWICE', 'A second host makes a new timeout red', 'twice'),
  scenario('RATCHET-HANGING-TEST-IS-RED', 'A hanging ratchet is red after two hosts', 'hanging'),
];
