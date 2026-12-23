// UNION-PR-ONLY-LIVE-WIRING — The union PR-only scene runs the real entry point
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { ElanBrain } from '../../../kit/elan-organ/brain.js';
import { liveUnionImplementation, type UnionLiveBodies } from '../../../kit/elan-organ/union-impl-live.js';
import { unionImplPolicy } from '../../../kit/elan-organ/union-impl.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { resetOpsValuesMemo } from '../../../kit/ops-values/reader.js';
import { SHARE_KEY } from '../../../land-graph/train/system-share.js';
import type { SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'UNION-PR-ONLY-LIVE-WIRING-ROOT',
    title: 'The union PR-only scene runs the real entry point',
    async run(ctx) {
      const baseDir = ctx.universeRoot;
      const remoteDir = join(baseDir, 'remote.git');
      const repoDir = join(baseDir, 'repo');
      const binDir = join(baseDir, 'bin');
      const statePath = join(baseDir, 'gh-state.json');
      const trainLogPath = join(baseDir, 'train-calls.jsonl');
      mkdirSync(remoteDir, { recursive: true });
      mkdirSync(repoDir, { recursive: true });
      mkdirSync(join(repoDir, 'bin'), { recursive: true });
      mkdirSync(binDir, { recursive: true });

      const gitAt = (cwd: string, args: readonly string[]) =>
        execFileSync('git', [...args], { cwd, encoding: 'utf8' }).trim();

      gitAt(remoteDir, ['init', '--bare', '--initial-branch=main']);
      gitAt(remoteDir, ['config', 'user.email', 'sim@elanous.invalid']);
      gitAt(remoteDir, ['config', 'user.name', 'sim']);
      gitAt(repoDir, ['init', '--initial-branch=main']);
      gitAt(repoDir, ['config', 'user.email', 'sim@elanous.invalid']);
      gitAt(repoDir, ['config', 'user.name', 'sim']);
      writeFileSync(join(repoDir, 'README.md'), 'seed\n');
      gitAt(repoDir, ['add', 'README.md']);
      gitAt(repoDir, ['commit', '-m', 'seed']);
      gitAt(repoDir, ['remote', 'add', 'origin', remoteDir]);
      gitAt(repoDir, ['push', '-u', 'origin', 'main']);

      // Fake train command: repo/bin/elanous.mjs invoked by spawnElanousSync in liveUnionImplementation.
      writeFileSync(join(repoDir, 'bin', 'elanous.mjs'), `#!/usr/bin/env bun
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
const prIdx = args.indexOf('run');
const pr = Number(args[prIdx + 1]);
const state = JSON.parse(readFileSync(${JSON.stringify(statePath)}, 'utf8'));
const row = state.prs[String(pr)];
const mergeSha = row.headRefOid;
row.state = 'MERGED';
row.mergeCommit = { oid: mergeSha };
writeFileSync(${JSON.stringify(statePath)}, JSON.stringify(state, null, 2));
appendFileSync(${JSON.stringify(trainLogPath)}, JSON.stringify({ pr, head: mergeSha }) + '\\n');
console.log(JSON.stringify({ landed: [{ pr, head: mergeSha, mergeSha }] }));
`);
      chmodSync(join(repoDir, 'bin', 'elanous.mjs'), 0o755);

      // Fake gh CLI: handles `pr create` and `pr view`, and seeds a passing cheap-check row for the opened PR.
      writeFileSync(join(binDir, 'gh'), `#!/usr/bin/env bun
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

delete process.env.ELANOUS_CONFIG_DIR;
const { submit } = await import(${JSON.stringify(join(REPO_ROOT, 'src/kit/gate-desk/index.js'))});
const { liveDeskStore, loadJobKinds } = await import(${JSON.stringify(join(REPO_ROOT, 'src/kit/gate-desk/live.js'))});

const args = process.argv.slice(2);
const state = JSON.parse(readFileSync(${JSON.stringify(statePath)}, 'utf8'));
if (args[0] === 'pr' && args[1] === 'create') {
  const pr = state.nextPr;
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const main = execFileSync('git', ['rev-parse', 'origin/main'], { encoding: 'utf8' }).trim();
  const url = 'https://example.invalid/repo/pull/' + pr;
  state.prs[String(pr)] = { number: pr, headRefOid: head, url, state: 'OPEN', mergeCommit: null };
  writeFileSync(${JSON.stringify(statePath)}, JSON.stringify(state, null, 2));

  const store = liveDeskStore(state.root);
  const kinds = loadJobKinds(${JSON.stringify(join(REPO_ROOT, 'graphs/policies/job-kinds.yaml'))});
  const params = { pr: String(pr), head, main, protocol: 'preland-importers-v1' };
  const { job } = submit(store, kinds, { kind: 'cheap-check', by: 'sim', params }, Date.now());
  const receiptPath = join(state.root, 'cheap-' + pr + '-' + head.slice(0, 8) + '.json');
  writeFileSync(receiptPath, JSON.stringify({ key: job.key, attempt: job.attempt, head, main, rc: 0, verdict: 'GREEN', failures: [] }));
  store.write({ ...job, status: 'done', endedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    result: { rc: 0, receiptPath, outTail: '' } });
  console.log(url);
  process.exit(0);
}
if (args[0] === 'pr' && args[1] === 'view') {
  const pr = args[2];
  console.log(JSON.stringify(state.prs[String(pr)]));
  process.exit(0);
}
console.error('unexpected gh args: ' + args.join(' '));
process.exit(1);
`);
      chmodSync(join(binDir, 'gh'), 0o755);

      const units = ['research', 'make', 'make', 'verify', 'review'].map((role, i) => ({
        id: `u${i}`, role, goal: `${role} ${i}`,
      }));
      const plan = () => ({
        policy: { ...unionImplPolicy(), live_enabled: true, acceptance_poll_ms: 100 },
        hosts: ['sim-host-a', 'sim-host-b', 'sim-host-c'],
      });
      const hosts = ['sim-host-a', 'sim-host-b', 'sim-host-c'];
      let serial = 0;

      const bodies: UnionLiveBodies = {
        start: async () => async req => {
          const id = `elan-${++serial}`;
          const unit = req.units[0]!;
          const branch = `OP/sim-union-${id}`;
          const base = unit.base ?? gitAt(repoDir, ['rev-parse', 'origin/main']);
          const blobFile = join(baseDir, `blob-${serial}.txt`);
          writeFileSync(blobFile, `unit ${serial} ${unit.id}\n`);
          const blobSha = gitAt(remoteDir, ['hash-object', '-w', blobFile]);
          const existingTree = gitAt(remoteDir, ['ls-tree', base]);
          const newEntry = `100644 blob ${blobSha}\tchange-${serial}.ts`;
          const treeInput = existingTree ? `${existingTree}\n${newEntry}\n` : `${newEntry}\n`;
          const treeSha = execFileSync('git', ['mktree'], { cwd: remoteDir, input: treeInput, encoding: 'utf8' }).trim();
          const commitSha = gitAt(remoteDir, ['commit-tree', treeSha, '-p', base, '-m', `unit ${serial}`]);
          gitAt(remoteDir, ['update-ref', `refs/heads/${branch}`, commitSha]);
          const host = hosts[serial % hosts.length]!;
          return {
            elan: id,
            host,
            branch,
            base,
            done: Promise.resolve({
              verdict: 'done',
              reason: 'done',
              artifacts: [],
              pid: serial,
              bodyKind: req.brain.family ?? 'claude',
              selectedBrain: req.brain.model,
              gbHours: 1,
              code: {
                kind: 'CODE',
                branch,
                base,
                head: commitSha,
                files: [`change-${serial}.ts`],
                tests: { head: commitSha, command: 'bun test', exitCode: 0, receipt: 'PASS' },
              },
            }),
          };
        },
        door: {
          async open(_need, _brain, launch) {
            const handle = await launch();
            return 'refused' in handle ? handle : { body: handle.elan, host: handle.host, handle };
          },
          release() {},
        },
        brain: (role, _i, level = 0) => ({
          family: role === 'review' ? 'codex' : 'claude',
          model: `sim-brain-${level}`,
          route: 'sim-brain',
        } as ElanBrain),
        autopsy: async () => 'retry',
      };

      const readTrainCalls = () => {
        try {
          return readFileSync(trainLogPath, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as { pr: number; head: string });
        } catch {
          return [];
        }
      };

      const prevPath = process.env.PATH ?? '';
      process.env.PATH = `${binDir}:${prevPath}`;
      try {
        const cases = [
          { name: 'default', pr: 10, sharePct: null as number | null, land: undefined as boolean | undefined, expectLanded: false },
          { name: 'land-share-0', pr: 10, sharePct: 0, land: true, expectLanded: false },
          { name: 'land-share-50-unowned', pr: 150, sharePct: 50, land: true, expectLanded: false },
          { name: 'land-share-50-owned', pr: 10, sharePct: 50, land: true, expectLanded: true },
        ] as const;

        let totalTrainCalls = 0;
        for (const c of cases) {
          const root = join(baseDir, `root-${c.name}`);
          mkdirSync(root, { recursive: true });
          resetOpsValuesMemo();
          if (c.sharePct !== null) {
            const setRes = await setOpsValue({ key: SHARE_KEY, value: c.sharePct, by: 'OP', why: `union ${c.name}` }, { stateRoot: root });
            assert.equal(setRes.ok, true, `${c.name}: setOpsValue failed: ${JSON.stringify(setRes)}`);
            resetOpsValuesMemo();
          }
          writeFileSync(statePath, JSON.stringify({ nextPr: c.pr, root, prs: {} }, null, 2));

          const beforeCalls = readTrainCalls().length;
          const result = await liveUnionImplementation(root, `cell-${c.name}`, 'Union live wiring', repoDir,
            { units, ...(c.land !== undefined ? { land: c.land } : {}) }, plan, undefined, bodies);
          const afterCalls = readTrainCalls();
          const deltaCalls = afterCalls.length - beforeCalls;

          assert.equal(result.ok, true, `${c.name}: ${JSON.stringify(result)}`);
          const acceptance = 'acceptance' in result ? result.acceptance : undefined;
          assert.equal(acceptance?.landed, c.expectLanded, `${c.name}: landed mismatch`);
          assert.equal(deltaCalls, c.expectLanded ? 1 : 0, `${c.name}: train call count mismatch`);
          if (c.expectLanded) assert.equal(afterCalls.at(-1)?.pr, c.pr);
          totalTrainCalls += deltaCalls;
          ctx.recorder.event('union.live.wiring', { case: c.name, pr: c.pr, sharePct: c.sharePct, land: c.land, landed: acceptance?.landed, trainCalls: deltaCalls });
        }

        assert.equal(totalTrainCalls, 1);
        ctx.recorder.event('simkit.metric', { tasks: cases.length, completed: cases.length, hints: 0, calls: totalTrainCalls });
        return { ok: true };
      } finally {
        process.env.PATH = prevPath;
      }
    },
  },
];
