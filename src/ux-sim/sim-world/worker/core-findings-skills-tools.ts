import { Command } from 'commander';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createSnapshotPool } from '../../../worker/capsule-snapshot-pool.js';
import { registerOfficeCommands } from '../../../resource-ledger/office-cli.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { playWeave } from '../../../graph-v2/play/play.js';
import { loadWeavePlayPolicy } from '../../../graph-v2/play/policy.js';
import { parseAssumptions } from '../../simkit/assumptions.js';
import type { SimWorldScenario } from '../types.js';

const yaml = `apiVersion: elanous.dev/graph/v2
graph: { id: core-timeout, version: 1.0.0, layer: flow, purpose: Exercise slow device }
loop:
  root: workflow
  stage: live
  trigger: { events: [test.run] }
entry: work
nodes:
  - { id: work, type: extract, requires: extract.item@1, with: { device: primary } }
edges:
  - { from: work, on: outcome, map: { ok: done, fail: failed } }
terminal: [done, failed]
`;
const assumptions = parseAssumptions(`apiVersion: elanous.dev/simkit-assumptions/v1
graph: core-timeout
default: slow
sets:
  - name: slow
    grid:
      primary: { kind: pod, state: slow, latencyMs: 101 }
`);
function check(value: unknown, message: string): asserts value { if (!value) throw Error(message); }
async function command(args: string[], cwd: string): Promise<string> {
  const p = Bun.spawn(args, { cwd, stdout: 'pipe', stderr: 'pipe' });
  const [out, err, status] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  if (status !== 0) throw Error(`${args[0]} failed: ${err}`);
  return out.trim();
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-SKILLS-TOOLS', title: 'Workspace, office ownership and Play device timeout',
  async run(ctx) {
    try {
      const fixture = join(ctx.universeRoot, 'fixture');
      const make = (tree: string, value: string) => {
        mkdirSync(join(tree, 'packages', 'widget'), { recursive: true });
        writeFileSync(join(tree, 'package.json'), JSON.stringify({ private: true, workspaces: ['packages/*'], dependencies: { widget: 'workspace:*' } }));
        writeFileSync(join(tree, 'packages', 'widget', 'package.json'), JSON.stringify({ name: 'widget', version: '1.0.0', main: 'index.js' }));
        writeFileSync(join(tree, 'packages', 'widget', 'index.js'), `export default '${value}';`);
      };
      make(fixture, 'first');
      await command([process.execPath, 'install', '--ignore-scripts'], fixture);
      const lock = readFileSync(join(fixture, 'bun.lock'));
      const pool = createSnapshotPool({
        exportPinned(sha, tree) { make(tree, sha.startsWith('a') ? 'first' : 'second'); writeFileSync(join(tree, 'bun.lock'), lock); },
        async installDependencies(tree) { await command([process.execPath, 'install', '--frozen-lockfile', '--ignore-scripts'], tree); },
      }, 'scene', join(ctx.universeRoot, 'snapshot'));
      for (const [sha, expected] of [['a'.repeat(40), 'first'], ['b'.repeat(40), 'second']] as const) {
        const ref = await pool.acquireSnapshot(sha);
        const actual = await command([process.execPath, '-e', "import value from 'widget'; console.log(value)"], ref.dir);
        check(actual === expected, `workspace import: expected ${expected}, got ${actual}`);
        await ref.release();
      }
      ctx.recorder.event('workspace.import', { ok: true });

      const path = join(ctx.universeRoot, 'office', 'events.jsonl');
      let output = '';
      const cli = new Command().exitOverride();
      registerOfficeCommands(cli, () => path, text => { output = text; });
      const run = async (...args: string[]) => { await cli.parseAsync(['office', ...args, '--json'], { from: 'user' }); return JSON.parse(output); };
      await run('group', 'add', 'mine', '--by', 'alice');
      await run('add', 'member', '--group', 'mine', '--role', 'member', '--by', 'alice');
      const orphan = (owner: string) => ({ event: 'world-actor' as const, at: new Date().toISOString(), by: owner,
        actor: { id: `${owner}-orphan`, kind: 'office-device' as const, mode: 'owner' as const, owner, registered: true, meta: { groupId: 'missing' } } });
      recordWorldEvents([orphan('bob')], path);
      const removed = await run('group', 'remove', 'mine', '--by', 'alice');
      recordWorldEvents([orphan('alice')], path);
      const repaired = await run('repair', '--by', 'alice');
      const rows = await run('list');
      check(removed.applied === 2 && repaired.applied === 1 && rows.find((r: any) => r.id === 'member').meta.groupId === null
        && rows.find((r: any) => r.id === 'alice-orphan').meta.groupId === null
        && rows.find((r: any) => r.id === 'bob-orphan').meta.groupId === 'missing', 'office orphan isolation');
      let refused = false;
      try { await run('tag', 'bob-orphan', '--tag', 'x', '--by', 'alice'); } catch { refused = true; }
      check(refused, 'foreign write not refused');
      ctx.recorder.event('office.isolation', { removed: removed.applied, repaired: repaired.applied, refused });

      const base = loadWeavePlayPolicy();
      const result = await playWeave({ yaml, root: ctx.universeRoot, assumptions, policy: { ...base, sim: { ...base.sim, nodeTimeoutMs: 100 } } });
      check(result.ok, `play failed to start: ${result.ok ? '' : result.error}`);
      const outcomes = result.play.steps.flatMap(s => s.type === 'node-exit' && s.node === 'work' ? [s.outcome] : []);
      ctx.recorder.event('play.timeout', { status: result.play.status, terminal: result.detail.lastNode, outcomes, calls: result.detail.calls });
      check(result.detail.lastNode === 'failed' && JSON.stringify(outcomes) === '["failed"]'
        && result.play.grid?.events.some(e => e.phase === 'timeout' && e.evidence === 'device latency 101ms exceeds 100ms')
        && result.play.grid.activeLeases === 0, `slow device did not time out: ${JSON.stringify({ terminal: result.detail.lastNode, outcomes, grid: result.play.grid })}`);
      return { ok: true };
    } catch (error) { return { ok: false, diff: String(error) }; }
  },
}];
