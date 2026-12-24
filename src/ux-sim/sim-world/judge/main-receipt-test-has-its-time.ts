import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { landedBatchScript, liveDeskStore, loadJobKinds, runJobOnce } from '../../../kit/gate-desk/live.js';
import { submit } from '../../../kit/gate-desk/index.js';
import { acceptPullReceipt, makePullReceiptUpload, readPullEnvelope } from '../../../kit/gate-desk/pull.js';
import { readPregateReceipt } from '../../../kit/receipt/index.js';
import { requiredSceneFixture } from '../../../kit/gate-desk/main-trip-fixture.js';
import type { Job } from '../../../kit/gate-desk/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-RECEIPT-TEST-HAS-ITS-TIME', title: 'A main receipt gives each test its policy time',
  async run() {
    const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'main-time-'));
    const failures: string[] = [];
    const equal = (part: string, expected: unknown, observed: unknown) => {
      if (JSON.stringify(expected) !== JSON.stringify(observed)) failures.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };
    const put = (path: string, text: string) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
    const git = (...args: string[]) => { const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
    try {
      git('init', '-qb', 'main'); git('config', 'user.name', 'Scene'); git('config', 'user.email', 'scene@example.invalid');
      requiredSceneFixture(root, put);
      put('package.json', '{"name":"main-time"}'); git('add', '.'); git('commit', '-qm', 'base');
      put('src/slow.test.ts', "import { test } from 'bun:test';\ntest('slow', async () => { await Bun.sleep(Number(process.env.SCENE_DELAY)); });\n");
      git('add', '.'); git('commit', '-qm', 'landed');
      const head = git('rev-parse', 'HEAD');
      const job: Job = { schema: 1, key: 'time', kind: 'pregate-light', by: 'JUDGE', status: 'running', attempt: 1,
        params: { pr: '1', head, merged: 'true', on_main: head }, submittedAt: '', queuedAt: '', updatedAt: '' };
      const realGit = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim();
      const realBun = process.execPath;
      put('fake/git', `#!/bin/sh\nif [ "$SCENE_HANG_GIT" = "$1" ]; then exec sleep 5; fi\nexec "${realGit}" "$@"\n`);
      put('fake/bun', `#!/bin/sh\nif [ "$1" = install ]; then exit 0; fi\ncase "$1" in bin/*.mjs) exec "${realBun}" "$SCENE_SCRIPT";; esac\nexec "${realBun}" "$@"\n`);
      put('fake/sim.js', `await Bun.sleep(Number(process.env.SCENE_DELAY)); console.log(JSON.stringify({schema:'simkit-receipt@1', verdict:'green', totals:{pass:1, failures:0}}));`);
      chmodSync(join(root, 'fake/git'), 0o755); chmodSync(join(root, 'fake/bun'), 0o755);
      const run = (delay: number, timeoutSec: number, timeoutMin = 2, hangGit = '', perTestTimeoutSec = 2, scene = '') => {
        const script = landedBatchScript('', [], { tripsAtOnce: 1, max: 1, eachSec: 60, startWithinSec: 60 }, { ...job, params: { ...job.params, scenes: scene } },
          { ratchet: { tests: ['src/slow.test.ts'], timeoutSec, perTestTimeoutSec }, timeoutMin, shortMs: 700 });
        const started = Date.now();
        const r = spawnSync(realBun, ['-e', script], { cwd: root, encoding: 'utf8', timeout: 10_000,
          env: { ...process.env, PATH: `${join(root, 'fake')}:${process.env.PATH}`, SCENE_DELAY: String(delay), SCENE_HANG_GIT: hangGit, SCENE_SCRIPT: join(root, 'fake/sim.js') } });
        const line = r.stdout?.split('\n').find(s => s.startsWith('__GATE_DESK_MAIN__ '));
        if (!line) throw new Error(`script did not answer: ${r.stderr}`);
        return { receipt: JSON.parse(line.slice('__GATE_DESK_MAIN__ '.length)), stdout: r.stdout, elapsed: Date.now() - started };
      };
      const deliver = (name: string, outputs: string[]) => {
        const state = join(root, name), store = liveDeskStore(state), kinds = loadJobKinds();
        const key = submit(store, kinds, { kind: 'pregate-light', by: 'JUDGE', params: { pr: '1', head, merged: 'true', on_main: head } }, Date.now()).job.key;
        const runner = { local: (_cmd: string, args: string[]) => { if (args[0] === 'push') return { rc: 0, stdout: '', stderr: '' }; const r = spawnSync(realGit, args, { cwd: root, encoding: 'utf8' }); return { rc: r.status, stdout: r.stdout, stderr: r.stderr }; }, ssh: () => { throw new Error('unexpected ssh'); } };
        const step = () => runJobOnce(state, key, Date.now, { pregateBoundary: { runner, seatState: state, pull: true }, onPregateLightDone() {} });
        for (const [i, output] of outputs.entries()) {
          const current = store.read(key)!; store.write({ ...current, status: 'running', host: `server-${i}`, startedAt: new Date().toISOString() });
          step(); const launched = store.read(key)!; const envelope = launched.remoteRun && readPullEnvelope(state, launched.remoteRun.id);
          if (!envelope) throw new Error('missing shipped envelope: ' + JSON.stringify(launched));
          equal(`U1/${name}/upload-${i}`, true, acceptPullReceipt(state, makePullReceiptUpload(envelope, { rc: 0, stdout: output, stderr: '\n__GATE_REMOTE_RC=0\n', ms: 1 })).ok);
          step();
        }
        return store.read(key)!;
      };
      const pass = run(1000, 3);
      equal('C1/longer-than-short/exit', 0, pass.receipt.results[0]?.exit);
      equal('U1/green-receipt/verdict', 'green', pass.receipt.verdict);
      equal('U1/green-receipt/main', head, pass.receipt.measuredOn);
      const secondPass = run(1000, 3);
      const green = deliver('green', [pass.stdout, secondPass.stdout]);
      const receipt = green.result?.receiptPath ? readPregateReceipt(dirname(green.result.receiptPath), { expectedPr: 1 }) : null;
      equal('U1/two-servers/green-receipt', head, receipt?.measuredOn ?? null);
      equal('U1/two-servers/identity', { head, servers: ['server-0', 'server-1'], tests: ['src/slow.test.ts'] }, receipt ? { head: receipt.head, servers: receipt.servers, tests: receipt.tests } : null);
      const cut = run(2000, 1);
      equal('E1/file-timeout/result', { name: 'src/slow.test.ts', exit: null, why: 'ran past 1 s' }, cut.receipt.results[0]);
      equal('E1/file-timeout/verdict', 'unmeasured', cut.receipt.verdict);
      equal('E1/file-timeout/reason', 'src/slow.test.ts: ran past 1 s', cut.receipt.why);
      const refused = deliver('cut', [cut.stdout, cut.stdout]);
      equal('E1/refusal/no-receipt', false, !!refused.result?.receiptPath);
      equal('E1/refusal/names-file', 'src/slow.test.ts: ran past 1 s', refused.result?.why);
      const deadline = run(4000, 5, 1.02, '', 5);
      equal('C1/job-deadline/verdict', 'unmeasured', deadline.receipt.verdict);
      equal('C1/job-deadline/bounded', true, deadline.elapsed < 2500);
      const single = run(1500, 3, 2, '', 1);
      equal('C1/per-test-policy', 'red', single.receipt.verdict);
      const hung = run(0, 2, 2, 'checkout');
      equal('E1/git-timeout/verdict', 'unmeasured', hung.receipt.verdict);
      equal('E1/git-timeout/short', true, hung.elapsed < 2500);
      const mixed = deliver('mixed', [cut.stdout, hung.stdout]);
      equal('E1/refusal/first-timeout-named', 'src/slow.test.ts: ran past 1 s', mixed.result?.why);
      const scenePass = run(1000, 3, 2, '', 2, 'judge/slow');
      equal('C1/scene-longer-than-short/exit', 0, scenePass.receipt.results[1]?.exit);
      const gitHung = run(0, 2, 2, 'merge-base');
      equal('E1/git-command/verdict', 'unmeasured', gitHung.receipt.verdict);
      equal('E1/git-command/short', true, gitHung.elapsed < 2500);
      const sceneCut = run(1200, 1, 2, '', 3, 'judge/slow');
      equal('E1/scene-timeout/result', { name: 'judge/slow', exit: null, why: 'ran past 1 s' }, sceneCut.receipt.results[1]);
      return failures.length ? { ok: false, diff: failures.join('\u2028'), reason: 'main receipt timing contract failed' } : { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
