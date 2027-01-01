// CAUSE-ELSEWHERE-D4E43D756D-2 — Supplied review work item does not override PR branch in train-batch-live
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ruleReviewFragmentPath } from '../../../../scripts/ratchets/changed-rules.js';
import type { SimWorldScenario } from '../types.js';

function isExpectedGate(args: string[]): boolean {
  return args.slice(0, 4).join(' ') === 'bin/elanous.mjs self gate --changed';
}

const repo = resolve(import.meta.dir, '../../../..');
const driver = String.raw`
import importlib.util, json, os, pathlib, subprocess, sys
spec = importlib.util.spec_from_file_location('train_batch', sys.argv[1])
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
root = pathlib.Path(sys.argv[2])
os.environ['ELANOUS_REVIEW_WORK_ITEM'] = 'capsule/unrelated-capsule-work-item'

def run_gate(items):
    cmd = m.build_remote_gate_command('base', 'head', 'bundle', 'tree', 'art', 'helper', 60, 2, '/usr/bin:/bin', '/tmp/scratch', review_work_items=items)
    gate = cmd.split('(timeout -k 10 ', 1)[1].split('; echo $? >', 1)[0]
    gate = 'timeout -k 10 ' + gate.split(' > art/gate.log', 1)[0]
    env = os.environ.copy()
    env.pop('ELANOUS_REVIEW_WORK_ITEM', None)
    env['PATH'] = str(root) + ':/usr/bin:/bin'
    r = subprocess.run(['sh', '-c', gate], env=env, text=True, capture_output=True)
    return {'rc': r.returncode, 'out': r.stdout.strip(), 'stderr': r.stderr, 'cmd': cmd}

single = run_gate([{'pr': '12', 'head': 'abc', 'branch': 'pr-target-branch'}])
multi = run_gate([])
print(json.dumps({
    'single': {'rc': single['rc'], 'out': single['out'], 'stderr': single['stderr'],
               'ratchet': 'env ELANOUS_REVIEW_WORK_ITEM=pr-target-branch bun run test:deterministic' in single['cmd'],
               'shards': '--shards 2 --fixed-shard-distribution --include-importers' in single['cmd']},
    'multi': {'rc': multi['rc'], 'out': multi['out'], 'stderr': multi['stderr']},
}))
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CAUSE-ELSEWHERE-D4E43D756D-2',
    title: 'Supplied review work item does not override PR branch in train-batch-live',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'gate-device');
      mkdirSync(root, { recursive: true });
      writeFileSync(join(root, 'bun'), '#!/bin/sh\nprintf "%s\\n" "${ELANOUS_REVIEW_WORK_ITEM-<missing>}"\n', { mode: 0o755 });
      const result = spawnSync('python3', ['-I', '-c', driver, join(repo, 'scripts/train/legacy/train-batch-live.py'), root], { encoding: 'utf8' });
      if (result.status !== 0) return { ok: false, reason: 'driver-failed', diff: result.stderr };
      const observed = JSON.parse(result.stdout) as {
        single: { rc: number; out: string; ratchet: boolean; shards: boolean; stderr: string };
        multi: { rc: number; out: string; stderr: string };
      };
      ctx.recorder.event('gate.environment', observed);

      // C1: supplied review work item must not override the PR branch or select an unrelated capsule fragment.
      if (observed.single.rc !== 0 || observed.single.out !== 'pr-target-branch') {
        return { ok: false, reason: 'pr-branch-overridden-by-supplied-review-work-item', diff: JSON.stringify(observed.single) };
      }
      const selectedFragment = ruleReviewFragmentPath(observed.single.out);
      if (selectedFragment !== '.rules/reviews/pr-target-branch.md') {
        return { ok: false, reason: 'unrelated-capsule-review-fragment-selected', diff: selectedFragment };
      }
      if (observed.multi.rc !== 0 || observed.multi.out !== '<missing>') {
        return { ok: false, reason: 'unrelated-capsule-work-item-leaked-to-multi-batch', diff: JSON.stringify(observed.multi) };
      }
      if (!observed.single.ratchet || !observed.single.shards) {
        return { ok: false, reason: 'other-path-changed', diff: JSON.stringify(observed.single) };
      }

      // U1: through the shipped main() entry, supplied ELANOUS_REVIEW_WORK_ITEM must not override pr_head_branch.
      const entryRoot = join(ctx.universeRoot, 'live-entry');
      mkdirSync(entryRoot, { recursive: true });
      const live = spawnSync('python3', ['-I', join(repo, 'src/ux-sim/fixtures/cause-elsewhere-live-driver.py'), join(repo, 'scripts/train/legacy/train-batch-live.py'), entryRoot], { encoding: 'utf8' });
      if (live.status !== 0) return { ok: false, reason: 'live-driver-failed', diff: live.stderr };
      const entry = JSON.parse(live.stdout.trim().split('\n').at(-1)!) as {
        observed: string; gate_argv: string[]; stopped: string; ratchet_review: string; ratchet_argv: string[]; typecheck_base: string;
      };
      ctx.recorder.event('live-entry.gate', entry);
      if (entry.observed !== 'other-branch') {
        return { ok: false, reason: 'live-entry-pr-branch-overridden', diff: JSON.stringify(entry) };
      }
      if (!isExpectedGate(entry.gate_argv)) {
        return { ok: false, reason: 'live-entry-wrong-gate', diff: JSON.stringify(entry) };
      }
      if (entry.stopped !== 'simulated artifact collection unavailable') {
        return { ok: false, reason: 'live-entry-did-not-reach-collection', diff: JSON.stringify(entry) };
      }

      // E1: existing ratchets, typecheck base, shards, and graph-node caller remain unchanged.
      if (entry.ratchet_review !== 'other-branch'
        || JSON.stringify(entry.ratchet_argv) !== JSON.stringify([
          'run', 'test:deterministic', 'test/rules-contract.test.ts', 'scripts/ratchets/*.test.ts',
          'src/instance/*ratchet*.test.ts', 'src/self-implement/graph-engine-map.test.ts',
          'src/self-implement/elanous-tui-spawn-identity.test.ts', 'apps/pwa/src/components/shell/sidebar-nav-items.test.ts',
        ])
        || entry.typecheck_base !== 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
        || !entry.gate_argv.includes('--fixed-shard-distribution')
        || !entry.gate_argv.includes('--include-importers')) {
        return { ok: false, reason: 'live-other-path-changed', diff: JSON.stringify(entry) };
      }
      const graph = spawnSync('python3', ['-m', 'unittest', 'test_graph_nodes'], {
        cwd: join(repo, 'scripts/train'),
        encoding: 'utf8',
        env: { ...process.env, HOME: entryRoot, TMPDIR: ctx.universeRoot, PYTHONDONTWRITEBYTECODE: '1' },
      });
      if (graph.status !== 0) return { ok: false, reason: 'graph-entry-regression', diff: graph.stderr };
      return { ok: true };
    },
  },
];
