// Exercise the real remote gate command builder and its shell invocation with a fake Bun device.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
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
os.environ['ELANOUS_REVIEW_WORK_ITEM'] = "owner's branch; literal"
items = [{'pr': '12', 'head': 'abc', 'branch': 'other-branch'}]
cmd = m.build_remote_gate_command('base', 'head', 'bundle', 'tree', 'art', 'helper', 60, 2, '/usr/bin:/bin', '/tmp/scratch', review_work_items=items)
gate = cmd.split('(timeout -k 10 ', 1)[1].split('; echo $? >', 1)[0]
gate = 'timeout -k 10 ' + gate.split(' > art/gate.log', 1)[0]
env = os.environ.copy()
env.pop('ELANOUS_REVIEW_WORK_ITEM')
env['PATH'] = str(root) + ':/usr/bin:/bin'
r = subprocess.run(['sh', '-c', gate], env=env, text=True, capture_output=True)
print(json.dumps({'rc': r.returncode, 'out': r.stdout.strip(), 'stderr': r.stderr, 'ratchet': 'env ELANOUS_REVIEW_WORK_ITEM=other-branch bun run test:deterministic' in cmd, 'shards': '--shards 2 --fixed-shard-distribution --include-importers' in cmd}))
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-D4E43D756D',
  title: 'Detached gate retains the launcher review work item',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'gate-device');
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'bun'), '#!/bin/sh\nprintf "%s\\n" "${ELANOUS_REVIEW_WORK_ITEM-<missing>}"\n', { mode: 0o755 });
    const result = spawnSync('python3', ['-I', '-c', driver, join(repo, 'scripts/train/legacy/train-batch-live.py'), root], { encoding: 'utf8' });
    if (result.status !== 0) return { ok: false, reason: 'driver-failed', diff: result.stderr };
    const observed = JSON.parse(result.stdout) as { rc: number; out: string; ratchet: boolean; shards: boolean; stderr: string };
    ctx.recorder.event('gate.environment', observed);
    const entryRoot = join(ctx.universeRoot, 'live-entry');
    mkdirSync(entryRoot, { recursive: true });
    const live = spawnSync('python3', ['-I', join(repo, 'src/ux-sim/fixtures/cause-elsewhere-live-driver.py'), join(repo, 'scripts/train/legacy/train-batch-live.py'), entryRoot], { encoding: 'utf8' });
    if (live.status !== 0) return { ok: false, reason: 'live-driver-failed', diff: live.stderr };
    const entry = JSON.parse(live.stdout.trim().split('\n').at(-1)!) as { observed: string; gate_argv: string[]; stopped: string; ratchet_review: string; ratchet_argv: string[]; typecheck_base: string };
    ctx.recorder.event('live-entry.gate', entry);
    if (entry.observed !== "owner's branch; literal") return { ok: false, reason: 'live-entry-work-item-missing', diff: JSON.stringify(entry) };
    if (!isExpectedGate(entry.gate_argv)) return { ok: false, reason: 'live-entry-wrong-gate', diff: JSON.stringify(entry) };
    if (entry.stopped !== 'simulated artifact collection unavailable') return { ok: false, reason: 'live-entry-did-not-reach-collection', diff: JSON.stringify(entry) };
    if (entry.ratchet_review !== 'other-branch' || JSON.stringify(entry.ratchet_argv) !== JSON.stringify(['run', 'test:deterministic', 'test/rules-contract.test.ts', 'scripts/ratchets/*.test.ts', 'src/instance/*ratchet*.test.ts', 'src/self-implement/graph-engine-map.test.ts', 'src/self-implement/elanous-tui-spawn-identity.test.ts', 'apps/pwa/src/components/shell/sidebar-nav-items.test.ts']) || entry.typecheck_base !== 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' || !entry.gate_argv.includes('--fixed-shard-distribution') || !entry.gate_argv.includes('--include-importers')) return { ok: false, reason: 'live-other-path-changed', diff: JSON.stringify(entry) };
    if (observed.rc !== 0 || observed.out !== "owner's branch; literal") return { ok: false, reason: 'gate-work-item-missing', diff: JSON.stringify(observed) };
    if (!observed.ratchet || !observed.shards) return { ok: false, reason: 'other-path-changed', diff: JSON.stringify(observed) };
    const graph = spawnSync('python3', ['-m', 'unittest', 'test_graph_nodes'], { cwd: join(repo, 'scripts/train'), encoding: 'utf8', env: { ...process.env, HOME: entryRoot, TMPDIR: ctx.universeRoot, PYTHONDONTWRITEBYTECODE: '1' } });
    if (graph.status !== 0) return { ok: false, reason: 'graph-entry-regression', diff: graph.stderr };
    return { ok: true };
  },
}];
