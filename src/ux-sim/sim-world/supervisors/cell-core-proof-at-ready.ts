// SIM-WORLD supervisors · CELL-CORE-PROOF-AT-READY (0.4.18 P0 · 12-17 09:5x).
// Done-when: a PR bound to a cell with a goal contract carries that contract's CORE scenes on its head, or pregate is RED
// «core-proof-absent: <cell>·<scene>»; a cell without a contract and a PR without a cell are untouched; one check — the same
// cellProofCheck ⊕ headSceneRegistry dev-review post-impl calls — reached by the pregate launcher through `eln work cell core-proof`.
// S: 12-17 09:2x — 449 of 648 contract cells had no runnable core proof; ready / pregate-light / land / review never asked whether the
//    PR carried the contract's core scene, so the judge butler was the first to refuse (after landing).
// Drives the REAL launcher (pregate.py main() with launcher argv `<pr> --light --focused …`) which calls the REAL CLI
// (`bun bin/elanous.mjs --config-dir <universe> work cell core-proof` → corePrProofRun → prCoreProof → cellProofCheck ⊕
// headSceneRegistry on a real commit) against a REAL board in an isolated universe. Patched only at the launcher's external edges:
// the host ledger / pick (no ssh probe) · the worker run (its argv is recorded · no ssh) · the customer-name gate (its own scanner ·
// not under test) · the author-tree scan and the promise check. gh = a PATH stub · HOME = the lane root · one commit per PR.
//   C1  contract cell whose core scene is NOT on the head → main() rc 1 · RED lane with steps [core-proof] and the
//       «core-proof-absent: <cell>·<scene>» line ⊕ the contract hash it judged · launched again with the same contract → only the
//       hash is compared (rc 3 · the head is not read) → the launcher's own output says PREGATE_SAME_HEAD_REFUSED with that lane's
//       receipt (completed_head_receipt · disposition refused) · the cache key carries the policy value too ·
//       the owner fixes the contract → launched again → the hash differs → checked in full → pass · dispatched (OP 12-17 10:4x)
//   C2  contract cell whose core scene IS registered (edge row unregistered — core only) → dispatched with --core-proof pass
//   E1  cell without a contract · PR without a cell → dispatched (pass · no effect) · an unreadable contract → dispatched with
//       --core-proof unmeasured (never a pass · never a block — the worker receipt carries it)
//   E2  a PR declaring one cell whose title mentions another → only the declared cell binds (dispatched · pass)
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { coreProofContractHash } from '../../../kit/cell-door/index.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { activeBoardVersion } from '../../../ops-dashboard/current-version.js';
import * as store from '../../../release-loop/feature-store.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const REGISTERED = 'supervisors/GOAL-CONTRACT-AT-REGISTRATION';
const BASE = 'b'.repeat(40);
const contract = (goal: string, core: string, edge: string) => ({
  contract: 'goal-contract@1', goal,
  core: [{ id: 'C1', claim: 'core claim', security4: 'none', proof: { kind: 'sim', ref: core, status: 'new' } }],
  edges: [{ id: 'E1', case: 'boundary', expect: 'pinned', proof: { kind: 'sim', ref: edge, status: 'new' } }],
  sim: { device: 'supervisors', status: 'exists' },
  universe: [{ id: 'U1', universe: 'test', event: 'synthetic', proof: { kind: 'sim', ref: edge, status: 'new' } }],
});
const BOARD = [
  { id: 'CCP-ABSENT', contract: contract('CCP-ABSENT', 'supervisors/GOAL-CCP-ABSENT-PROOF', 'supervisors/GOAL-CCP-ABSENT-PROOF') },
  { id: 'CCP-PRESENT', contract: contract('CCP-PRESENT', REGISTERED, 'supervisors/GOAL-CCP-EDGE-NOT-YET') },
  { id: 'CCP-NOCONTRACT' },
  { id: 'CCP-UNREADABLE', contract: { contract: 'goal-contract@1', goal: 'CCP-UNREADABLE' } },
];
const PRS: Record<string, { title: string; body: string }> = {
  '47991': { title: '[OP] CCP-ABSENT — 고침', body: '칸: CCP-ABSENT' },
  '47992': { title: '[OP] CCP-PRESENT — 고침', body: '칸: CCP-PRESENT' },
  '47993': { title: '[OP] CCP-NOCONTRACT — 고침', body: '칸: CCP-NOCONTRACT' },
  '47994': { title: 'docs: 오타', body: '' },
  '47995': { title: '[OP] CCP-UNREADABLE — 고침', body: '칸: CCP-UNREADABLE' },
  '47996': { title: '[OP] CCP-PRESENT — CCP-ABSENT 의 후속 메모', body: '칸: CCP-PRESENT' },
};

/** The universe is ONE dir for the in-process board write and the CLI child (a test runner's ELANOUS_STATE_DIR would win over
 *  --config-dir and split them). */
function withUniverse<T>(cfg: string, f: () => T): T {
  const old = getElanousConfigDirOverride(); const oldState = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = cfg;
  setElanousConfigDir(cfg, 'programmatic');
  try { return f(); } finally {
    if (old) setElanousConfigDir(old, 'programmatic'); else resetElanousConfigDir();
    if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState;
  }
}

export interface CoreProofResult { readonly [pr: string]: unknown }

export function runCoreProofScene(root: string): CoreProofResult {
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).stdout.trim();
  const cfg = join(root, 'cfg'); const bin = join(root, 'bin'); const home = join(root, 'home'); const prs = join(root, 'prs');
  for (const d of [cfg, bin, home, prs]) mkdirSync(d, { recursive: true });
  const boardVersion = withUniverse(cfg, () => {
    const v = activeBoardVersion();
    const at = new Date().toISOString();
    store.mutate(v, store.releasedVersion(), `${v}-dev.0`, (data) => {
      for (const c of BOARD) data.items.push({ id: c.id, title: `칸 ${c.id}`, status: 'yellow', priority: 'P0', doneCriterion: '장면', updatedAt: at, updatedBy: 'sim', ...(c.contract ? { contract: c.contract } : {}) } as never);
      return true;
    });
    return v;
  });
  // every PR on this checkout's HEAD (a pregate checkout may hold no history) · each launch gets its own in-flight lock dir
  const headOf = (_n: string) => head;
  for (const [n, p] of Object.entries(PRS)) writeFileSync(join(prs, `${n}.json`), JSON.stringify({ ...p, number: Number(n), state: 'OPEN', headRefName: `OP/sim-${n}`, headRefOid: headOf(n), baseRefOid: BASE, baseRefName: 'main' }));
  // the external boundary: gh answers `pr view <n>` from the recorded PRs · eln = this checkout's CLI in the isolated universe
  writeFileSync(join(bin, 'gh'), `#!/bin/sh
[ "$1" = pr ] && [ "$2" = view ] && [ -f "${prs}/$3.json" ] && exec cat "${prs}/$3.json"
[ "$1" = api ] && case "$2" in *compare*) echo ${BASE}; exit 0;; esac
exit 1
`);
  // --repo = this checkout (the head the scene names lives here, not in a host's HQ repo) · the bun running this scene — a PATH `bun` may be a heavy-offload shim that queues for a slot (msb1 12-17: the scene hung 240 s)
  writeFileSync(join(bin, 'eln'), `#!/bin/sh
echo "$*" >> "${join(root, 'eln-calls')}"
exec "${process.execPath}" "${join(REPO, 'bin/elanous.mjs')}" --config-dir "${cfg}" "$@" --repo "${REPO}"
`);
  chmodSync(join(bin, 'gh'), 0o755); chmodSync(join(bin, 'eln'), 0o755);
  // the REAL launcher main() — patched only at its external edges: the host ledger / host pick (no ssh probe), the worker run (the
  // argv it would send is recorded · no ssh), the customer-name gate (its own bun scanner · not under test), the author-tree scan
  // and the promise check (gh / local worktrees). gh itself is the PATH stub; HOME is the lane root.
  const py = `import json,sys,os
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0, ${JSON.stringify(join(REPO, 'seat-state/RES/tools'))})
import pregate
class Sent(Exception): pass
sent = {}
def run_host_worker(host, argv):
    sent['argv'] = argv; raise Sent()
def pick(args, avoid=None): args.host = args.host or 'sim'
def calls():
    p = ${JSON.stringify(join(root, 'eln-calls'))}
    rows = open(p).read().splitlines() if os.path.exists(p) else []
    return (sum('--if-hash' not in r for r in rows), sum('--if-hash' in r for r in rows))
launch_no = [0]
import io, contextlib
def main_once(pr):
    sent.clear()
    buf_out, buf_err = io.StringIO(), io.StringIO()
    launch_no[0] += 1
    os.environ['RES_INFLIGHT_DIR'] = ${JSON.stringify(join(root, 'inflight'))} + '/' + str(launch_no[0])
    sys.argv = ['pregate.py', pr, '--light', '--focused', 'test/rules-contract.test.ts']
    with contextlib.redirect_stdout(buf_out), contextlib.redirect_stderr(buf_err):
        try: rc = pregate.main()
        except Sent: rc = 'dispatched'
        except SystemExit as e: rc = 'exit %s' % e.code
    argv = sent.get('argv') or []
    i = argv.index('--core-proof') if '--core-proof' in argv else -1
    return rc, (argv[i + 1] if i >= 0 else None), buf_out.getvalue() + buf_err.getvalue()
out = {}
with patch.object(Path, 'home', return_value=Path(${JSON.stringify(home)})), \\
     patch.object(pregate, 'load_host_admission', return_value=(('sim',), ('sim',), {'sim': 1.0})), \\
     patch.object(pregate, 'select_launcher_host', pick), patch.object(pregate, 'run_host_worker', run_host_worker), \\
     patch.object(pregate, 'customer_name_rejection', return_value=None), patch.object(pregate, 'dirty_caller_worktree', return_value=None), \\
     patch.object(pregate, 'promise_check', return_value=None):
    for pr in json.loads(sys.argv[1]):
        before = calls()
        rc, core, printed = main_once(pr)
        head = json.load(open(${JSON.stringify(prs)} + '/' + pr + '.json'))['headRefOid']
        lane = pregate.customer_name_lane(int(pr), head, 'core-proof')
        after = calls()
        # fullChecks = core-proof calls without a lane hash · hashChecks = calls carrying the lane's hash (--if-hash): rc 3 when the
        # contracts are unchanged (no head read) · a full check in the same call when they changed
        row = {'rc': rc, 'coreProofArg': core, 'fullChecks': after[0] - before[0], 'hashChecks': after[1] - before[1], 'redLane': lane.is_dir()}
        if lane.is_dir():
            rec = json.load(open(lane / 'receipt.json'))
            row['steps'] = [s['name'] for s in rec['steps']]; row['failure'] = rec['failure']; row['contractHash'] = bool(rec.get('coreProofContract'))
            # the cache the train and the desk read: the core-proof lane is a launcher refusal for this head
            cached = pregate.completed_head_receipt(int(pr), head)
            row['cache'] = cached and {'disposition': cached.get('disposition'), 'reason': cached.get('reason')}
            # the launcher's own output: the second launch says it refused the same head from THIS lane's receipt
            row['sameHeadRefused'] = ('PREGATE_SAME_HEAD_REFUSED head=%s receipt=%s' % (head, lane / 'receipt.json')) in printed
        out.setdefault(pr, []).append(row)
print('\\n@@CORE-PROOF-SCENE ' + json.dumps(out))`;
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}`, GH_TOKEN: 'sim', ELANOUS_STATE_DIR: cfg, ELANOUS_STATE_DIR_SOURCE: 'explicit', PREGATE_SELF_HOST: 'sim', RES_INFLIGHT_DIR: join(root, 'inflight') };
  const launch = (prList: string[]): Record<string, unknown> => {
    const r = spawnSync('python3', ['-B', '-c', py, JSON.stringify(prList)], { encoding: 'utf8', env, timeout: 240_000 });
    if (r.status !== 0) return { error: `python rc ${r.status}: ${(r.stderr ?? '').trim().split('\\n').slice(-3).join(' | ')}` };
    const line = r.stdout.split('\n').find(l => l.startsWith('@@CORE-PROOF-SCENE '));
    return line ? JSON.parse(line.slice('@@CORE-PROOF-SCENE '.length)) as Record<string, unknown> : { error: `no scene line: ${r.stdout.slice(-300)} | ${(r.stderr ?? '').slice(-300)}` };
  };
  const first = launch(['47991', '47991', '47992', '47993', '47994', '47995', '47996']);
  // the owner fixes CCP-ABSENT's contract (its core now names a registered scene) — the same head is checked again and passes
  withUniverse(cfg, () => store.mutate(boardVersion, store.releasedVersion(), `${boardVersion}-dev.0`, (data) => {
    const cell = data.items.find((i: { id: string }) => i.id === 'CCP-ABSENT') as { contract?: unknown } | undefined;
    if (cell) cell.contract = contract('CCP-ABSENT', REGISTERED, 'supervisors/GOAL-CCP-ABSENT-PROOF');
    return true;
  }));
  const fixed = launch(['47991']);
  // the cache key carries the policy value the check reads — a policy change re-checks the same head and contract
  const cells = ['CCP-ABSENT'];
  const policyKeyed = coreProofContractHash(cells, BOARD as never, { sceneExpectGreen: true }) !== coreProofContractHash(cells, BOARD as never, { sceneExpectGreen: false });
  return { ...first, '47991-after-contract-fix': (fixed['47991'] as unknown[] | undefined) ?? fixed, policyKeyed };
}

const ABSENT = 'core-proof-absent: CCP-ABSENT·supervisors/GOAL-CCP-ABSENT-PROOF';
const LANE = { redLane: true, steps: ['core-proof'], failure: ABSENT, contractHash: true, cache: { disposition: 'refused', reason: ABSENT } };
const DISPATCHED = (arg: string) => [{ rc: 'dispatched', coreProofArg: arg, fullChecks: 1, hashChecks: 0, redLane: false }];

export const EXPECTED: CoreProofResult = {
  '47991': [
    // first launch: the head is read · RED lane keeps the contract hash it judged
    { rc: 1, coreProofArg: null, fullChecks: 1, hashChecks: 0, ...LANE, sameHeadRefused: false },
    // same head · same contract (OP 12-17 10:4x): only the hash is compared — refused from the lane, the head is not read again
    { rc: 1, coreProofArg: null, fullChecks: 0, hashChecks: 1, ...LANE, sameHeadRefused: true },
  ],
  '47992': DISPATCHED('pass'),
  '47993': DISPATCHED('pass'),
  '47994': DISPATCHED('pass'),
  // unmeasured never passes and never blocks: the worker carries it into the receipt
  '47995': DISPATCHED('unmeasured'),
  '47996': DISPATCHED('pass'),
  // same head · contract fixed → the one call carries the lane hash, the hash differs → checked in full → pass · the RED lane
  // retired · dispatched
  '47991-after-contract-fix': [{ rc: 'dispatched', coreProofArg: 'pass', fullChecks: 0, hashChecks: 1, redLane: false }],
  policyKeyed: true,
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CELL-CORE-PROOF-AT-READY',
  title: 'A PR bound to a contract cell carries its core scenes on the head or pregate is RED core-proof-absent · no contract / no cell = no effect · one shared check',
  async run(ctx): Promise<SimWorldScenarioOutcome> {
    const got = runCoreProofScene(ctx.universeRoot);
    ctx.recorder.event('cell-core-proof-at-ready', { ...got });
    return JSON.stringify(got) === JSON.stringify(EXPECTED)
      ? { ok: true }
      : { ok: false, reason: 'cell core proof at ready', diff: `expected ${JSON.stringify(EXPECTED)} got ${JSON.stringify(got)}` };
  },
}];
