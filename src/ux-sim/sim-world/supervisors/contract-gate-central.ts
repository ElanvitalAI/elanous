// SIM-WORLD supervisors · CONTRACT-GATE-CENTRAL (0.4.20 P0 · OP 12-18 20:1x · 대표 «요구사항은 중앙화 로직을 통과해 진행»).
// Done-when: the pregate launcher's core-proof step plans the PR's bound cells' PRESENT core contract scenes («contract-scene:
// <CELL>·<world>/<SCENE>») and the gate worker RUNS them on the gate tree through `work cell contract-scenes` — a red or
// expected-red scene = RED «contract-scene-red», a run that cannot finish = said in the receipt (rc 2 · never green).
// S: 12-18 — 32 PRs landed with contract cells the judge then refused (greens 0/h): registered was read as proved.
// Drives the REAL launcher (pregate.py main() with launcher argv) → its REAL core-proof call (`bin/elanous.mjs work cell core-proof`
// on a board in an isolated universe · gh / ls-remote / host pick / ssh dispatch are the only stubs) → the plan it parses → the worker
// argv it would send → the REAL worker entry (pregate.worker · host binding / checkout / install / ratchets isolated) → the REAL CLI →
// SimKit on REAL scene modules. No verdict below is written by this scene (#48025 r1 must ③ · r1b).
//   C1  PR head = this checkout ⊕ one commit flipping a real baseline-red scene's registry row to green (the 12-18 shape: registered
//       green · runs red). A cell whose core is UX-MAIL-379332 → launcher plans it → worker LIGHT_PASS (green) · a cell whose core
//       is HEAL-LADDER-SURGERY-QUICKWIN → launcher plans it (registry says green) → worker RED contract-scenes_RED
//   E1  a scene that cannot run on the worker tree → the check goes on and the receipt says «core scene not measured» (never green)
//   E2  two cells sharing one scene → it runs once, both cells named · a cell without a contract and a PR without a cell → no
//       plan (no effect) · an absent core scene is named by core-proof (rc 1 · never planned) · the C0 device row is a world,
//       never planned
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { activeBoardVersion } from '../../../ops-dashboard/current-version.js';
import * as store from '../../../release-loop/feature-store.js';
import { corePrProofRun, type BoardCell } from '../../../kit/cell-door/index.js';
import { contractScenePlan, formatContractScene, runContractScenes } from '../../../kit/contract-gate/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PRESENT = 'supervisors/UX-MAIL-379332';   // registered green on this tree · runs green (a few seconds)
const RED = 'supervisors/HEAL-LADDER-SURGERY-QUICKWIN';   // registered · runs red (baseline-red)
const WORKER = resolve(REPO, 'seat-state/RES/tools/test_pregate_contract_scenes_worker.py');
const ABSENT = 'supervisors/GOAL-CGC-NEVER-WRITTEN';
const contract = (goal: string, cores: string[], device = false) => ({
  contract: 'goal-contract@1', goal,
  core: [
    ...(device ? [{ id: 'C0', claim: 'build sim device', security4: 'none', proof: { kind: 'sim', ref: 'supervisors/BUILD-SIM-DEVICE', status: 'new' } }] : []),
    ...cores.map((ref, i) => ({ id: `C${i + 1}`, claim: `core ${i + 1}`, security4: 'none', proof: { kind: 'sim', ref, status: 'exists' } })),
  ],
  edges: [{ id: 'E1', case: 'boundary', expect: 'pinned', proof: { kind: 'sim', ref: ABSENT, status: 'new' } }],
  sim: { device: 'supervisors', status: 'exists' },
});
const BOARD = [
  { id: 'CGC-PRESENT', contract: contract('CGC-PRESENT', [PRESENT], true) },
  { id: 'CGC-SHARED', contract: contract('CGC-SHARED', [PRESENT]) },
  { id: 'CGC-ABSENT', contract: contract('CGC-ABSENT', [ABSENT]) },
  { id: 'CGC-NOCONTRACT' },
] as unknown as BoardCell[];

export interface ContractGateResult { readonly [k: string]: unknown }

/** The universe is ONE dir for the in-process board write and the CLI child (same as CELL-CORE-PROOF-AT-READY). */
function withUniverse<T>(cfg: string, f: () => T): T {
  const old = getElanousConfigDirOverride(); const oldState = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = cfg;
  setElanousConfigDir(cfg, 'programmatic');
  try { return f(); } finally {
    if (old) setElanousConfigDir(old, 'programmatic'); else resetElanousConfigDir();
    if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState;
  }
}

const git = (cwd: string, ...a: string[]): string => {
  const r = spawnSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@local', ...a], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${(r.stderr ?? '').trim()}`);
  return r.stdout.trim();
};

/** #48025 r1b must: the REAL launcher (pregate.py main() with launcher argv) → its REAL core-proof call (`bin/elanous.mjs work cell
 *  core-proof` on a board in an isolated universe) → the plan it parses → the worker argv it would send over ssh (the only cut) →
 *  the REAL worker entry (pregate.worker · host binding / checkout / install / ratchets isolated) → the REAL CLI → SimKit on REAL
 *  scene modules. The PR head is a commit on a scratch worktree of this checkout whose only change flips the registry's expect row of
 *  a real baseline-red scene to green — the 12-18 incident shape (registered green · runs red). Nothing here writes a verdict. */
function launcherToWorker(root: string): Record<string, unknown> {
  const cfg = join(root, 'cfg'); const bin = join(root, 'bin'); const home = join(root, 'home'); const prs = join(root, 'prs'); const tree = join(root, 'tree');
  for (const d of [cfg, bin, home, prs]) mkdirSync(d, { recursive: true });
  const base = git(REPO, 'rev-parse', 'HEAD');
  // Keep worktree metadata inside the fake universe; the checkout's common git dir may be read-only.
  const isolatedGit = join(root, 'isolated.git');
  git(REPO, 'clone', '--bare', '--shared', REPO, isolatedGit);
  git(isolatedGit, 'worktree', 'add', '--detach', tree, base);
  try {
    for (const nm of ['node_modules', 'apps/pwa/node_modules']) if (existsSync(join(REPO, nm)) && !existsSync(join(tree, nm))) symlinkSync(join(REPO, nm), join(tree, nm));
    const shard = join(tree, 'src/ux-sim/worlds/expect/supervisors/heal-ladder-surgery-quickwin.json');
    const doc = JSON.parse(readFileSync(shard, 'utf8')) as { entries: Record<string, { expect: string; greenSince?: string }> };
    doc.entries[RED]!.expect = 'green'; doc.entries[RED]!.greenSince = 'sim: registry flipped, scene unchanged';
    writeFileSync(shard, JSON.stringify(doc, null, 2) + '\n');
    git(tree, 'add', shard);
    git(tree, 'commit', '-q', '--no-verify', '-m', 'sim: registry says green');
    const head = git(tree, 'rev-parse', 'HEAD');
    withUniverse(cfg, () => {
      const v = activeBoardVersion(); const at = new Date().toISOString();
      store.mutate(v, store.releasedVersion(), `${v}-dev.0`, (data) => {
        for (const [id, ref] of [['CGC-GREEN', PRESENT], ['CGC-RED', RED]] as const)
          data.items.push({ id, title: `칸 ${id}`, status: 'yellow', priority: 'P0', doneCriterion: '장면', updatedAt: at, updatedBy: 'sim', contract: contract(id, [ref]) } as never);
        return true;
      });
    });
    for (const [n, cell] of [['48111', 'CGC-GREEN'], ['48112', 'CGC-RED']] as const)
      writeFileSync(join(prs, `${n}.json`), JSON.stringify({ title: `[OP] ${cell}`, body: `칸: ${cell}`, number: Number(n), state: 'OPEN', headRefName: `OP/sim-${n}`, headRefOid: head, baseRefOid: base, baseRefName: 'main' }));
    writeFileSync(join(bin, 'gh'), `#!/bin/sh
[ "$1" = pr ] && [ "$2" = view ] && [ -f "${prs}/$3.json" ] && exec cat "${prs}/$3.json"
[ "$1" = api ] && case "$2" in *compare*) echo ${base}; exit 0;; esac
exit 1
`);
    writeFileSync(join(bin, 'eln'), `#!/bin/sh
exec "${process.execPath}" "${join(REPO, 'bin/elanous.mjs')}" --config-dir "${cfg}" "$@" --repo "${tree}"
`);
    chmodSync(join(bin, 'gh'), 0o755); chmodSync(join(bin, 'eln'), 0o755);
    const py = `import json,sys,os,io,contextlib
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0, ${JSON.stringify(join(REPO, 'seat-state/RES/tools'))})
import pregate
from test_pregate_contract_scenes_worker import run_worker
class Sent(Exception): pass
sent = {}
def run_host_worker(host, argv):
    sent['argv'] = argv; raise Sent()
def pick(args, avoid=None): args.host = args.host or 'sim'
out = {}
with patch.object(Path, 'home', return_value=Path(${JSON.stringify(home)})), \\
     patch.object(pregate, 'load_host_admission', return_value=(('sim',), ('sim',), {'sim': 1.0})), \\
     patch.object(pregate, 'select_launcher_host', pick), patch.object(pregate, 'run_host_worker', run_host_worker), \\
     patch.object(pregate, 'customer_name_rejection', return_value=None), patch.object(pregate, 'dirty_caller_worktree', return_value=None), \\
     patch.object(pregate, 'scratch_policy', return_value=json.dumps(dict(root=${JSON.stringify(join(root, 'scratch'))}, hours=1))), \\
     patch.object(pregate, 'promise_check', return_value=None), \\
     patch.object(pregate, 'remote_pr_head', lambda pr: json.load(open(${JSON.stringify(prs)} + '/%s.json' % int(pr)))['headRefOid']):
    for n, pr in enumerate(['48111', '48112']):
        sent.clear(); os.environ['RES_INFLIGHT_DIR'] = ${JSON.stringify(join(root, 'inflight'))} + '/' + str(n)
        sys.argv = ['pregate.py', pr, '--light']
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf), contextlib.redirect_stderr(buf):
            try: rc = pregate.main()
            except Sent: rc = 'dispatched'
        argv = sent.get('argv') or []
        plan = argv[argv.index('--contract-scenes') + 1] if '--contract-scenes' in argv else ''
        row = {'launcher': rc, 'plan': plan}
        if rc == 'dispatched':
            wrc, receipt = run_worker(plan, real_repo=${JSON.stringify(tree)})
            row.update(worker=wrc, status=receipt['status'], failure=receipt.get('failure'), contractScenes=(receipt.get('contractScenes') or {}).get('status'))
        else: row['tail'] = buf.getvalue()[-400:]
        out[pr] = row
print('@@CGC ' + json.dumps(out))`;
    const env = { ...process.env, ELANOUS_CAPSULE_PROD_DISPATCH: '0', PATH: `${bin}:${process.env.PATH ?? ''}`, GH_TOKEN: 'sim', ELANOUS_STATE_DIR: cfg, ELANOUS_STATE_DIR_SOURCE: 'explicit', PREGATE_SELF_HOST: 'sim',
      RES_INFLIGHT_DIR: join(root, 'inflight'), PREGATE_LOCAL_GIT: isolatedGit };
    const r = spawnSync('python3', ['-B', '-c', py], { encoding: 'utf8', env, timeout: 500_000 });
    const line = (r.stdout ?? '').split('\n').find(l => l.startsWith('@@CGC '));
    return line ? JSON.parse(line.slice(6)) as Record<string, unknown> : { error: `python rc ${r.status}: ${(r.stderr ?? '').trim().split('\n').slice(-4).join(' | ')}` };
  } finally {
    spawnSync('git', ['-C', isolatedGit, 'worktree', 'remove', '--force', tree]);
  }
}

export async function runContractGateScene(): Promise<ContractGateResult> {
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).stdout.trim();
  const launch = (pr: string, title: string, body: string) => corePrProofRun({ pr, head, repo: REPO },
    { prView: () => JSON.stringify({ title, body, headRefName: `OP/${pr}`, headRefOid: head }), board: () => BOARD });
  const present = await launch('48101', '[OP] CGC-PRESENT', '칸: CGC-PRESENT');
  const shared = await launch('48102', '[OP] 둘', '칸: CGC-PRESENT · CGC-SHARED');
  const absent = await launch('48103', '[OP] CGC-ABSENT', '칸: CGC-ABSENT');
  const none = await launch('48104', 'docs: 오타', '');
  const noContract = await launch('48105', '[OP] CGC-NOCONTRACT', '칸: CGC-NOCONTRACT');
  const plan = contractScenePlan(present.stdout);
  const sharedPlan = contractScenePlan(shared.stdout);
  // the real worker entry for a scene that cannot run on its tree (the launcher never plans one — the plan crosses ssh as text)
  const worker = (tokens: string[]): { rc?: number; status?: string; failure?: string | null; contractScenes?: string; raw?: string } => {
    const r = spawnSync('python3', [WORKER, REPO, tokens.join(',')], { cwd: REPO, env: { ...process.env, ELANOUS_CAPSULE_PROD_DISPATCH: '0' }, encoding: 'utf8', timeout: 280_000 });
    try { return JSON.parse((r.stdout ?? '').trim().split('\n').pop() ?? ''); } catch { return { failure: `worker probe rc ${r.status}: ${(r.stderr ?? '').slice(-200)}` }; }
  };
  const unmeasured = worker([`CGC-ABSENT·${ABSENT}`]);
  const root = mkdtempSync(join(tmpdir(), 'sim-cgc-launch-'));
  let e2e: Record<string, unknown>;
  try { e2e = launcherToWorker(root); } finally { rmSync(root, { recursive: true, force: true }); }
  const runs: string[] = [];
  const sharedRun = await runContractScenes(sharedPlan, async (ref) => { runs.push(ref); return 'green'; });
  return {
    presentCode: present.code, plan: plan.map(formatContractScene),
    e2e,
    unmeasured: [unmeasured.rc, unmeasured.status, unmeasured.failure, unmeasured.contractScenes],
    unmeasuredLine: /^contract-scene-unmeasured: CGC-ABSENT·supervisors\/GOAL-CGC-NEVER-WRITTEN /mu.test(unmeasured.raw ?? ''),
    sharedPlan: sharedPlan.map(s => s.cell), sharedRuns: runs.length, sharedGreen: sharedRun.green,
    absentCode: absent.code, absentPlanned: contractScenePlan(absent.stdout).length,
    nonePlanned: contractScenePlan(none.stdout).length + contractScenePlan(noContract.stdout).length, noneCode: none.code + noContract.code,
  };
}

const EXPECT: ContractGateResult = {
  presentCode: 0, plan: [`CGC-PRESENT·${PRESENT}`],
  e2e: {
    '48111': { launcher: 'dispatched', plan: `CGC-GREEN·${PRESENT}`, worker: 0, status: 'LIGHT_PASS_NOT_FULL_GATE', failure: null, contractScenes: 'green' },
    '48112': { launcher: 'dispatched', plan: `CGC-RED·${RED}`, worker: 1, status: 'RED', failure: 'contract-scenes_RED', contractScenes: 'red' },
  },
  unmeasured: [0, 'LIGHT_PASS_NOT_FULL_GATE', null, 'noted'], unmeasuredLine: true,
  sharedPlan: ['CGC-PRESENT', 'CGC-SHARED'], sharedRuns: 1, sharedGreen: [`CGC-PRESENT·${PRESENT}`, `CGC-SHARED·${PRESENT}`],
  absentCode: 1, absentPlanned: 0, nonePlanned: 0, noneCode: 0,
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CONTRACT-GATE-CENTRAL',
    title: 'pregate 가 PR 에 묶인 칸 계약의 코어 장면을 게이트 트리에서 실제로 돌린다 — 빨강(또는 expected-red)이면 RED contract-scene-red 줄',
    async run(ctx) {
      const got = await runContractGateScene();
      ctx.recorder.event('contract-gate', got);
      if (JSON.stringify(Object.keys(got).sort()) !== JSON.stringify(Object.keys(EXPECT).sort()))
        return simWorldFailure(`unexpected contract gate result keys: ${JSON.stringify(Object.keys(got))}`, 'contract gate verdict differs');
      for (const [k, v] of Object.entries(EXPECT)) {
        if (JSON.stringify(got[k]) !== JSON.stringify(v)) return simWorldFailure(`${k}: ${JSON.stringify(got[k])} ≠ ${JSON.stringify(v)}`, 'contract gate verdict differs');
      }
      return { ok: true };
    },
  },
];
