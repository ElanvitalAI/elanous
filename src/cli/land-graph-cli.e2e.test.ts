// Test universe: the real CLI (`bun bin/elanous.mjs --config-dir <scratch> land graph …`) against a scratch git remote,
// a fake `gh` shim (PR records in a JSON file) and a land command that really merges into the scratch remote with
// --match-head-commit semantics and the isolation check (homedir hardcode → exit 9, as op-direct-land-v2.sh).
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { runLandTrain, type TrainPorts } from '../land-graph/train/body.js';
import { parseLandTrainPolicy, type Car } from '../land-graph/train/plan.js';
import { scanHardcodeCandidates } from '../../scripts/ci-isolation-hardcode-gate.js';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { simCli } from '../ux-sim/in-process-cli.js';

const REPO = resolve(import.meta.dir, '../..');
let T = '';
const git = (cwd: string, ...a: string[]) => {
  const r = spawnSync('git', a, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
  if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

async function cli(...args: string[]) {
  const r = await simCli(['land', ...args], { mode: 'spawn', allowPaths: [['land']], stateRoot: join(T, 'cfg'), cwd: REPO, timeoutMs: 60_000,
    env: { LAND_GRAPH_GH: join(T, 'gh'), ELANOUS_SEAT_STATE: join(T, 'seat-state'), LAND_WORLD: T } });
  return { status: r.exitCode, stdout: r.stdout, stderr: r.stderr };
}
const prs = () => JSON.parse(readFileSync(join(T, 'prs.json'), 'utf8')) as Record<string, { state: string; headRefOid: string; files: { path: string }[] }>;

// The graph no longer submits lands; the train owns the real orchestration. Git and the
// checks are isolated at the external boundary, while the train graph runs unchanged.
async function train(n: number) {
  const w = join(T, 'work');
  const pr = prs()[String(n)]!;
  const car: Car = { pr: n, head: pr.headRefOid, files: pr.files.map(f => f.path), changedLines: 1, priorRefusals: 0, receipt: 'scratch-green' };
  const ports: TrainPorts = {
    async main() { git(w, 'fetch', '-q', 'origin'); return git(w, 'rev-parse', 'origin/main'); },
    async build(base, cars) {
      git(w, 'checkout', '-q', '-B', 'test-build', base);
      const merged: Car[] = []; const conflicts: { car: Car; why: string; withMain: boolean }[] = [];
      for (const c of cars) {
        const r = spawnSync('git', ['merge', '-q', '--no-edit', c.head], { cwd: w, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
        if (r.status === 0) merged.push(c);
        else { git(w, 'merge', '--abort'); conflicts.push({ car: c, why: 'merge conflict', withMain: true }); }
      }
      return { commit: merged.length ? git(w, 'rev-parse', 'HEAD') : null, merged, conflicts };
    },
    async check(commit) {
      const files = git(w, 'ls-tree', '--name-only', commit);
      const bad = files.split('\n').includes('b.ts') && scanHardcodeCandidates(git(w, 'show', `${commit}:b.ts`)).length > 0;
      return bad
        ? { verdict: 'red', detail: 'isolation-gate: b.ts', signature: 'isolation:b.ts', failingFiles: ['b.ts'] }
        : { verdict: 'green', detail: 'scratch isolation green' };
    },
    async land(c) {
      const r = spawnSync('zsh', [join(T, 'land.zsh'), String(c.pr), c.head], { cwd: w, encoding: 'utf8', env: { ...process.env, LAND_WORLD: T, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
      return { landed: r.status === 0, detail: `${r.stdout}${r.stderr}`, ...(r.status === 0 ? { mergeSha: git(w, 'rev-parse', 'origin/main') } : {}) };
    },
    now: Date.now,
    ledger: () => {},
  };
  const policy = parseLandTrainPolicy(readFileSync(join(REPO, 'graphs/policies/land-train.yaml'), 'utf8'));
  return runLandTrain([car], ports, policy, { root: join(T, `train-${n}`) });
}

function branch(n: number, file: string, body: string) {
  const w = join(T, 'work');
  git(w, 'checkout', '-q', '-B', `pr${n}`, 'origin/main'); writeFileSync(join(w, file), body); git(w, 'add', '.'); git(w, 'commit', '-qm', `pr ${n}`);
  git(w, 'push', '-q', '-f', 'origin', `pr${n}`);
  const head = git(w, 'rev-parse', 'HEAD');
  const rd = join(T, 'seat-state', 'RES', 'evidence', 'PREGATE-GREEN', `${n}-${head.slice(0, 12)}-minim5`); const raw = join(T, 'raw', String(n));
  mkdirSync(rd, { recursive: true }); mkdirSync(raw, { recursive: true });
  const focusedRaw = ' 7 pass\n 0 fail\n';
  writeFileSync(join(raw, 'focused.raw'), focusedRaw);
  const receipt = JSON.stringify({ pr: n, head, host: 'minim5', status: 'LIGHT_PASS_NOT_FULL_GATE', focused: [`${file}.test.ts`], rawDir: raw, rawSha256: { 'focused.raw': createHash('sha256').update(focusedRaw).digest('hex') }, steps: [{ name: 'focused', exit: 0 }], security: { status: 'CLEAN', candidates: [] } });
  writeFileSync(join(rd, 'receipt.json'), receipt);
  writeFileSync(join(rd, 'SUMMARY.json'), JSON.stringify({ pr: n, head, host: 'minim5', status: 'LIGHT_PASS_NOT_FULL_GATE', receipt: join(rd, 'receipt.json'), receiptSha256: createHash('sha256').update(receipt).digest('hex') }));
  return { number: n, headRefOid: head, baseRefName: 'main', isDraft: false, state: 'OPEN', title: `pr ${n}`, author: { login: 'tc-bot' }, files: [{ path: file }] };
}

beforeAll(() => {
  T = mkdtempSync(join(tmpdir(), 'land-universe-'));
  git(T, 'init', '-q', '--bare', '-b', 'main', 'remote.git');
  git(T, 'clone', '-q', join(T, 'remote.git'), 'work');
  const w = join(T, 'work'); writeFileSync(join(w, 'README.md'), 'x\n'); git(w, 'add', '.'); git(w, 'commit', '-qm', 'init'); git(w, 'push', '-q', 'origin', 'HEAD:main');
  git(w, 'fetch', '-q');
  const list = [branch(1, 'a.ts', 'export const a = 1;\n'), branch(2, 'b.ts', "import { homedir } from 'node:os';\nexport const p = homedir() + '/.elanous';\n"),
    branch(3, 'c.ts', 'export const c = 1;\n'), branch(4, 'shared.ts', 'export const s = 4;\n'), branch(5, 'shared.ts', 'export const s = 5;\n')];
  writeFileSync(join(T, 'prs.json'), JSON.stringify(Object.fromEntries(list.map(p => [p.number, p]))));
  writeFileSync(join(T, 'gh'), `#!/usr/bin/env bun
const fs = require('node:fs'); const db = JSON.parse(fs.readFileSync(process.env.LAND_WORLD + '/prs.json', 'utf8'));
const a = process.argv.slice(2);
if (a[0] === 'pr' && a[1] === 'list') console.log(JSON.stringify(Object.values(db).filter(p => p.state === 'OPEN')));
else if (a[0] === 'pr' && a[1] === 'view') console.log(JSON.stringify(db[a[2]]));
else process.exit(2);
`); chmodSync(join(T, 'gh'), 0o755);
  // Land command: real merge into the scratch remote (match-head), isolation check on the merge result.
  writeFileSync(join(T, 'land.zsh'), `PR=$1 H=$2; W=$LAND_WORLD/work; cd $W || exit 3
git fetch -q origin || exit 3
[ "$(git rev-parse origin/pr$PR)" = "$H" ] || { echo "STOP merge rc=1 (head moved)"; exit 7; }
git checkout -q -B land origin/main && git merge -q --no-edit $H >/dev/null 2>&1 || { git merge --abort 2>/dev/null; echo "STOP merge rc=1 (conflict)"; exit 7; }
grep -rq 'homedir()' --include='*.ts' . && { echo "STOP isolation-gate rc=1"; exit 9; }
git push -q origin land:main || exit 7
bun -e "const f=process.env.LAND_WORLD+'/prs.json';const fs=require('fs');const d=JSON.parse(fs.readFileSync(f));d['$PR'].state='MERGED';fs.writeFileSync(f,JSON.stringify(d))"
echo merged
`);
  mkdirSync(join(T, 'cfg'), { recursive: true });
  writeFileSync(join(T, 'federation.yaml'), 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
  writeFileSync(join(T, 'cfg', 'config.json'), JSON.stringify({ land: { graph: { mode: 'live', slots: 2, repo: join(T, 'work'), orgPath: join(T, 'federation.yaml'), landCmd: join(T, 'land.zsh'), authors: { 'tc-bot': 'TC' } } } }));
  mkdirSync(join(T, 'seat-state', 'OP'), { recursive: true });
});
afterAll(() => { if (T && !process.env.KEEP) rmSync(T, { recursive: true, force: true }); });

describe('land graph · test universe (real CLI · scratch remote · fake gh)', () => {
  test('hold → land 1 · refuse-isolation 2 · race 4/5 · hold 3 stays', async () => {
    const h0 = await cli('hold', '3', '--reason', 'JUD NO-GO', '--by', 'JUD'); expect(h0.stderr + h0.status).toBe('0');
    const summary = join(T, 'seat-state', 'RES', 'evidence', 'PREGATE-GREEN', `1-${prs()['1']!.headRefOid.slice(0, 12)}-minim5`, 'SUMMARY.json');
    const savedSummary = readFileSync(summary);
    unlinkSync(summary);
    const missing = await cli('graph', 'plan', '--json');
    expect(missing.status).toBe(0);
    expect(JSON.parse(missing.stdout).decisions.find((d: { pr: number }) => d.pr === 1).action).toBe('wait');
    writeFileSync(summary, savedSummary);
    const plan = await cli('graph', 'plan', '--json');
    expect(plan.status).toBe(0);
    expect(JSON.parse(plan.stdout).decisions.map((d: { pr: number; action: string }) => `${d.pr}:${d.action}`)).toEqual(['1:land', '2:land', '3:hold', '4:wait', '5:wait']);

    const t1 = await cli('graph', 'tick', '--json'); expect(t1.status).toBe(0);
    expect(JSON.parse(t1.stdout).landed).toEqual([]); // Graph records readiness; only the train lands.
    const one = await train(1);
    expect(one.landed.map(r => r.pr)).toEqual([1]);
    expect(prs()['1']!.state).toBe('MERGED');
    const two = await train(2);
    expect(two.landed).toEqual([]);
    expect(two.culprits.map(r => r.pr)).toEqual([2]);
    expect(prs()['2']!.state).toBe('OPEN');
    const four = await train(4);
    expect(four.landed.map(r => r.pr)).toEqual([4]);
    const five = await train(5);
    expect(five.landed).toEqual([]);
    expect(five.sentBack.map(r => [r.pr, r.why])).toEqual([[5, 'conflict in train: merge conflict']]);
    expect(prs()['3']!.state).toBe('OPEN');
    expect(git(join(T, 'work'), 'log', 'origin/main', '--format=%s').split('\n').filter(s => s.startsWith('pr ')).sort()).toEqual(['pr 1', 'pr 4']);

    const st = await cli('graph', 'status'); expect(st.stdout).toContain('HOLD #3 · JUD NO-GO (JUD)');
  }, 120_000);
});
