// PREGATE-AUTHOR-TREE-CALLER-ONLY-2: exercise pregate.main(), not an extracted guard AST.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const pregate = resolve(import.meta.dir, '../../../../seat-state/RES/tools/pregate.py');

// Patch only network/host/receipt edges: keep argparse, the PR guard, and git's real worktree state.
// A clean caller reaches review_work_item; the sentinel stops before any dispatch or receipt write.
const harness = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location('fixture_pregate', sys.argv[1])
p = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = p
spec.loader.exec_module(p)
class ReachedDispatch(Exception): pass
class Guard:
    def note(self, value): pass
    def finish(self): pass
p.load_host_admission = lambda *_: (['fixture'], [], [])
p.select_launcher_host = lambda args, *rest: setattr(args, 'host', 'fixture')
p.check_identity = lambda *args: None
p.completed_head_receipt = lambda *args: None
p.sweep_dead_inflight = lambda *args: None
p.acquire_inflight_lock = lambda *args: (lambda: None)
p.raise_on_signals = lambda *args: None
p.LaneGuard = lambda *args: Guard()
# pregate reads a PR through gh_read (51109d5c71) and its head through ls-remote.
PR = {'number': 1, 'state': 'OPEN', 'isDraft': False, 'headRefOid': 'a' * 40, 'baseRefOid': 'b' * 40,
      'baseRefName': 'main', 'headRefName': 'pr', 'title': 'Fixture', 'body': ''}
def gh_read(args):
    if args[:3] != ['pr', 'view', '1']: raise AssertionError('unexpected gh read: ' + ' '.join(args))
    return json.dumps({k: PR[k] for k in args[args.index('--json') + 1].split(',')})
p.gh_read = gh_read
p.local_pr_info = lambda pr: None
p.remote_pr_head = lambda pr: PR['headRefOid']
p.customer_name_rejection = lambda args: None  # fetches the real commits; fixture shas have none
p.core_proof_rejection = lambda *args, **kwargs: (None, None, {})  # reads PR 1 from GitHub
p.review_work_item = lambda *args: (_ for _ in ()).throw(ReachedDispatch())
sys.argv = [sys.argv[1], 'a' * 40, '--base', 'b' * 40, '--pr', '1', '--focused', 'src/fixture.test.ts']
try:
    p.main()
except ReachedDispatch:
    print('PREGATE_CALLER_GUARD_PASSED')
except SystemExit as exc:
    sys.exit(exc.code)
else:
    raise AssertionError('pregate did not reach review_work_item')
`;

export interface PregateRun { readonly status: number | null; readonly stdout: string; readonly stderr: string }

export interface PregateCallerFixtureResult { readonly clean: PregateRun; readonly dirty: PregateRun; readonly caller: string; readonly callerReal: string }

/** Run the real pregate.main() from `cwd` for PR 1 whose head branch is `pr`; host/network/receipt edges are stubbed. */
export function runPregateMainFrom(cwd: string, inflightDir: string): PregateRun {
  mkdirSync(join(inflightDir, 'land-graph'), { recursive: true });
  writeFileSync(join(inflightDir, 'land-graph/customer-names.txt'), 'FictionalZorpli\n');
  const result = spawnSync('python3', ['-B', '-c', harness, pregate], {
    cwd, encoding: 'utf8', timeout: 20_000,
    env: { ...process.env, HOME: inflightDir, ELANOUS_STATE_DIR: inflightDir, ELANOUS_STATE_DIR_SOURCE: 'explicit', RES_INFLIGHT_DIR: inflightDir },
  });
  return { status: result.status, stdout: result.stdout ?? '', stderr: `${result.stderr ?? ''}${result.error?.message ?? ''}` };
}

export function runLivePregateCallerFixtures(): PregateCallerFixtureResult {
  const root = mkdtempSync(join(tmpdir(), 'pregate-caller-live-'));
  const caller = join(root, 'caller');
  const sibling = join(root, 'sibling');
  const git = (...args: string[]) => {
    const run = spawnSync('git', args, { encoding: 'utf8', timeout: 15_000 });
    if (run.status !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr}`);
  };
  try {
    git('init', '-q', '-b', 'pr', caller);
    git('-C', caller, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-qm', 'initial');
    git('-C', caller, 'worktree', 'add', '--force', '-q', sibling, 'pr');
    writeFileSync(join(sibling, 'unfinished'), 'dirty sibling');
    const run = () => runPregateMainFrom(caller, join(root, 'inflight'));
    const clean = run();
    writeFileSync(join(caller, 'unfinished'), 'dirty caller');
    const dirty = run();
    // macOS 러너는 git --show-toplevel이 /private/var… 실경로로 풀려 돌아온다(RED 44426-4972585f6349-minim5) — 소멸 전 실경로를 남긴다(#44258 부류의 경로 단언 수습)
    const callerReal = realpathSync(caller);
    return { clean, dirty, caller, callerReal };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PREGATE-AUTHOR-TREE-CALLER-ONLY-LIVE-PREGATE',
  title: 'Live pregate admits clean caller with dirty sibling and refuses dirty caller',
  async run(ctx) {
    const { clean, dirty, caller, callerReal } = runLivePregateCallerFixtures();
    // dirty 거부 마커의 경로는 git --show-toplevel이 돌려보낸 형태를 그대로 인용한다 — 논리 경로와 실경로(/private/var…) 둘 다 수용
    const refusedMarker = (text: string) => text.includes(`PREGATE_REFUSED AUTHOR_TREE_DIRTY ${caller}`)
      || text.includes(`PREGATE_REFUSED AUTHOR_TREE_DIRTY ${callerReal}`);
    const passed = clean.status === 0 && clean.stdout.includes('PREGATE_CALLER_GUARD_PASSED')
      && dirty.status === 2 && refusedMarker(dirty.stderr);
    ctx.recorder.event('self-implement:pregate-caller-only-live', {
      cleanStatus: clean.status, dirtyStatus: dirty.status, passed,
      cleanTail: clean.stdout.slice(-160), dirtyTail: dirty.stderr.slice(-240),
    });
    return passed ? { ok: true } : {
      ok: false, reason: 'live pregate caller-only acceptance failed',
      diff: `clean rc=${clean.status} ${clean.stdout} ${clean.stderr}\ndirty rc=${dirty.status} ${dirty.stdout} ${dirty.stderr}`,
    };
  },
}];
