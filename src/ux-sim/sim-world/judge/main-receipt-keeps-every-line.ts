import { requiredSceneFixture } from '../../../kit/gate-desk/main-trip-fixture.js';
// Real small git repo → desk pull job → two servers → receipt file → collector → judge.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds, runJobOnce } from '../../../kit/gate-desk/live.js';
import { acceptPullReceipt, makePullReceiptUpload, readPullEnvelope } from '../../../kit/gate-desk/pull.js';
import { pregateLaneDir, readPregateReceipt } from '../../../kit/receipt/index.js';
import { collectPrFacts } from '../../../judge-butler/collector.js';
import { judgeCell } from '../../../judge-butler/done-when.js';
import type { GitRun } from '../../../git-fs/smart-run.js';
import type { GateRemoteRunner } from '../../../self-implement/gate-remote.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'MAIN-RECEIPT-KEEPS-EVERY-LINE', pr = 1527;
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'Every product and assertion line and own scene survives a two-server main trip',
  async run(ctx) {
    const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'sc-1527d-lines-'));
    const repo = join(root, 'repo'), bin = join(root, 'bin'), failures: string[] = [];
    mkdirSync(repo); mkdirSync(bin);
    const equal = (point: string, expected: unknown, actual: unknown) => {
      if (JSON.stringify(expected) !== JSON.stringify(actual)) failures.push(`${point}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
    };
    const gitBin = execFileSync('which', ['git'], { encoding: 'utf8', timeout: 10_000 }).trim();
    const git: GitRun = (args, opts) => {
      const r = spawnSync(gitBin, args, { cwd: repo, encoding: 'utf8', timeout: opts?.timeoutMs ?? 10_000 });
      return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? String(r.error ?? '') };
    };
    const run = (...args: string[]) => { const r = git(args); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
    const put = (path: string, text: string) => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); };
    const commit = (title: string) => { run('add', '.'); run('commit', '--allow-empty', '-qm', title); return run('rev-parse', 'HEAD'); };
    try {
      run('init', '-qb', 'main'); run('config', 'user.name', 'Scene'); run('config', 'user.email', 'scene@invalid');
      put('package.json', '{"name":"every-line"}');
      put('src/product.ts', 'export const existing = 0;\n');
      put('src/value.ts', 'export const measuredValue = 2;\n');
      // A small real scene executable: it loads the committed pack and runs its committed module.
      put('bin/elanous.mjs', `import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
const id = process.argv[4];
const pack = Bun.YAML.parse(readFileSync('src/ux-sim/worlds/packs/judge/own.yaml', 'utf8'));
const row = pack.scenarios.find(row => 'judge/' + row.id === id);
const module = await import(resolve(row.module));
const outcome = await module.simWorldScenarios.find(scene => 'judge/' + scene.id === id).run();
console.log(JSON.stringify({schema:'simkit-receipt@1',verdict:outcome.ok?'green':'red',totals:{pass:outcome.ok?1:0,failures:outcome.ok?0:1}}));
process.exitCode = outcome.ok ? 0 : 1;
`);
      const pack = 'src/ux-sim/worlds/packs/judge/own.yaml';
      const prefix = 'schema: 1\nworld: judge\nscenarios:\n';
      const oldRow = '  - id: OLD-SCENE\n    module: src/ux-sim/sim-world/judge/old.ts\n';
      const changedBefore = '  - id: CHANGED-SCENE\n    module: src/ux-sim/sim-world/judge/old.ts\n';
      const changedAfter = changedBefore.replace('old.ts', 'own.ts');
      const ownRow = '  - id: OWN-SCENE\n    module: src/ux-sim/sim-world/judge/own.ts\n';
      put(pack, prefix + oldRow + changedBefore);
      put('src/ux-sim/sim-world/judge/old.ts', "export const simWorldScenarios = ['OLD-SCENE', 'CHANGED-SCENE'].map(id => ({ id, run: () => ({ ok: true }) }));\n");
      requiredSceneFixture(repo, put);
      const base = commit('base');
      const first = 'export const firstProductLine = 1;\n', second = 'export const secondProductLine = 2;\n';
      const product = 'export const existing = 0;\n' + first + second;
      const assertion = "import { expect, test } from 'bun:test';\nimport { measuredValue } from './value';\ntest('multi', () => {\n  expect(2)\n    .toBe(2);\n  expect(measuredValue).toBe(\n    2\n  );\n});\n";
      put('src/product.ts', product); put('src/product.test.ts', assertion);
      const packText = prefix + oldRow + changedAfter + ownRow;
      put(pack, packText);
      put('src/ux-sim/sim-world/judge/own.ts', "import { existsSync } from 'node:fs';\nexport const simWorldScenarios = ['OWN-SCENE', 'CHANGED-SCENE'].map(id => ({ id, run: () => ({ ok: !existsSync('scene-fails') }) }));\n");
      const landing = commit(id);
      writeFileSync(join(bin, 'bun'), `#!/usr/bin/env python3
import os,sys
if sys.argv[1]=='install': sys.exit(0)
os.execv(${JSON.stringify(process.execPath)}, [${JSON.stringify(process.execPath)}]+sys.argv[1:])
`, { mode: 0o755 });
      const kinds = loadJobKinds();
      const cases = ['own-scene-red', 'product-line', 'matcher-line', 'expected-value', 'same-cell-replacement', 'same-cell-removal', 'same-cell-assertion', 'omitted-scene-receipt', 'move-in-file', 'move-to-file', 'move-to-two-files', 'missing-pack', 'missing-scene', 'merge-landing'] as const;
      for (const name of cases) {
        run('checkout', '-qb', name, landing);
        if (name === 'product-line' || name === 'same-cell-removal') put('src/product.ts', product.replace(first, ''));
        if (name === 'matcher-line') put('src/product.test.ts', assertion.replace('    .toBe(2);\n', ''));
        if (name === 'expected-value' || name === 'same-cell-assertion') { put('src/product.test.ts', assertion.replace('    2\n', '    3\n')); put('src/value.ts', 'export const measuredValue = 3;\n'); }
        if (name === 'same-cell-replacement') put('src/product.ts', product.replace(first, first.replace('= 1', '= 7')));
        if (name === 'move-in-file') put('src/product.ts', first + 'export const existing = 0;\n' + second);
        if (name === 'move-to-file') { put('src/product.ts', product.replace(first, '')); put('src/moved.ts', first); }
        if (name === 'move-to-two-files') { put('src/product.ts', 'export const existing = 0;\n'); put('src/moved-first.ts', first); put('src/moved-second.ts', second); }
        if (name === 'own-scene-red') put('scene-fails', 'another cell broke the own scene\n');
        if (name === 'missing-pack') rmSync(join(repo, pack));
        if (name === 'missing-scene') put(pack, prefix + oldRow + changedAfter);
        let head = landing, merge = landing;
        let measuredOn: string;
        if (name === 'merge-landing') {
          put('followup', 'a second PR commit without tests or packs\n'); head = commit('PR followup');
          run('checkout', '-qb', 'merge-main', base); run('merge', '--no-ff', '-qm', id, head);
          merge = measuredOn = run('rev-parse', 'HEAD');
        } else measuredOn = commit(name.startsWith('same-cell-') ? id : 'OTHER-CELL');
        run('update-ref', 'refs/remotes/origin/main', measuredOn);
        const state = join(root, name), store = liveDeskStore(state);
        const job = submit(store, kinds, { kind: 'pregate-light', by: 'JUDGE', params: { pr: String(pr), head, merged: 'true', on_main: measuredOn } }, Date.now()).job;
        const runner: GateRemoteRunner = {
          local(_cmd, args) { if (args[0] === 'push') return { rc: 0, stdout: '', stderr: '' }; const r = git(args); return { rc: r.status, stdout: r.stdout, stderr: r.stderr }; },
          ssh() { throw new Error('scene uses pull transport'); },
        };
        const step = () => runJobOnce(state, job.key, Date.now, { pregateBoundary: { runner, seatState: state, pull: true }, onPregateLightDone() {} });
        for (const host of ['server-a', 'server-b']) {
          const current = store.read(job.key)!;
          store.write({ ...current, status: 'running', host, startedAt: new Date().toISOString() });
          step();
          const launched = store.read(job.key)!;
          const envelope = launched.remoteRun && readPullEnvelope(state, launched.remoteRun.id);
          if (!envelope) throw new Error(`${name}/${host}: no desk envelope`);
          const command = /ELANOUS_STATE_DIR="\$W\/state" ELANOUS_GATE_REMOTE_CHILD=1 [\s\S]*? <\/dev\/null/u.exec(envelope.script)?.[0];
          if (!command) throw new Error('no desk workload');
          const work = spawnSync('sh', ['-c', command], { cwd: repo, encoding: 'utf8', timeout: 60_000,
            env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, W: state, ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
          const measured = work.stdout.split('\n').filter(line => line.startsWith('__GATE_DESK_MAIN__ ')).map(line => JSON.parse(line.slice('__GATE_DESK_MAIN__ '.length))) as Array<{ scenes: string[]; results: Array<{ name: string; exit: number | null }> }>;
          equal(`${name}/${host}/own-scene-ran`, name === 'missing-pack' ? [] : name === 'missing-scene' ? ['judge/CHANGED-SCENE'] : ['judge/CHANGED-SCENE', 'judge/OWN-SCENE'], measured[0]?.scenes);
          if (name === 'own-scene-red') equal(`${name}/${host}/scene-failed`, 1, measured[0]?.results.find(r => r.name === 'judge/OWN-SCENE')?.exit);
          const upload = acceptPullReceipt(state, makePullReceiptUpload(envelope, { rc: 0, stdout: work.stdout, stderr: work.stderr + `\n__GATE_REMOTE_RC=${work.status ?? 125}\n`, ms: 1 }));
          equal(`${name}/${host}/upload`, true, upload.ok); step();
          if (host === 'server-a') equal(`${name}/first-server-no-receipt`, undefined, store.read(job.key)?.result?.receiptPath);
        }
        const path = join(pregateLaneDir('PREGATE-GREEN', state), `${pr}-${head.slice(0, 12)}-server-b`);
        if (name === 'omitted-scene-receipt') {
          const raw = JSON.parse(readFileSync(join(path, 'receipt.json'), 'utf8')) as { scenes: string[] };
          raw.scenes = raw.scenes.filter(s => s !== 'judge/OWN-SCENE');
          writeFileSync(join(path, 'receipt.json'), JSON.stringify(raw));
        }
        const parsed = existsSync(join(path, 'receipt.json')) ? readPregateReceipt(path, { expectedPr: pr }) : null;
        equal(`${name}/two-server-receipt`, name === 'own-scene-red' ? undefined : ['server-a', 'server-b'], parsed?.servers);
        const reads: string[][] = [];
        const boundedGit: GitRun = (args, opts) => { reads.push([...args]); return git(args, opts); };
        const facts = collectPrFacts([pr], { merged: new Map([[pr, merge], [pr + 1, measuredOn]]), landedHead: () => head,
          mainReceiptGit: boundedGit, prMeta: n => ({ head: n === pr ? head : measuredOn, files: ['src/product.ts', 'src/product.test.ts', pack, 'src/ux-sim/sim-world/judge/own.ts'], title: n === pr || name.startsWith('same-cell-') ? id : 'OTHER-CELL', body: '' }),
          cells: [{ id }], receipt: () => parsed ? { ...parsed, dir: path, focusedFiles: parsed.tests?.length ?? 0, focused: { exit: 0 } } : null,
          security: () => [], securityPostLand: () => true });
        equal(`${name}/at-most-60-reads`, true, reads.length <= 60);
        equal(`${name}/one-history-log`, name === 'own-scene-red' ? 0 : 1, reads.filter(args => args[0] === 'log').length);
        const verdict = judgeCell({ id, status: 'yellow', evidence: `PR #${pr}` }, facts);
        const expected = name === 'own-scene-red' ? 'missing' : name === 'omitted-scene-receipt' ? 'main-receipt-scene-not-run' : name === 'product-line' || name === 'missing-pack' || name === 'missing-scene' ? 'main-receipt-part-lost' : name === 'matcher-line' || name === 'expected-value' ? 'main-receipt-assertion-lost' : 'accepted';
        const actual = name === 'own-scene-red' ? verdict.kind : verdict.kind === 'sign' ? 'accepted' : /main-receipt-[a-z-]+/u.exec(verdict.why)?.[0] ?? verdict.why;
        equal(`${name}/judge`, expected, actual);
        if (name === 'product-line') equal(`${name}/lost-file-and-line`, true, verdict.why.includes('src/product.ts:2: export const firstProductLine = 1;'));
        ctx.recorder.event('main-receipt.every-line', { name, expected, actual, verdict: verdict.kind, why: verdict.why });
      }
      return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
