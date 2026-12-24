import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { addItem } from '../../../release-loop/checklist.js';
import { writeRoster } from '../../../kit/work-pull/index.js';
import { runWorkRosterCli } from '../../../kit/work-pull/roster-cli.js';
import { liveDeps, loadFleetConductorPolicy, nodeRead, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ROSTER-SET-KEEPS-WORKING-RANK', title: 'Setting the next roster preserves the working release rank',
  async run(ctx) {
    // A mission's universe and TMPDIR can be inside the protected operational root. Keep its fixture ledger outside it.
    const isolated = isInsideOpsRoot(ctx.universeRoot) ? mkdtempSync('/tmp/roster-rank-scene-') : null;
    const root = isolated ?? ctx.universeRoot, current = '9.9.21', next = '9.9.22', missing = '9.9.23';
    const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    const oldState = process.env.ELANOUS_STATE_DIR;
    setElanousConfigDir(root);
    process.env.ELANOUS_STATE_DIR = root;
    try {
      for (const [version, ids] of [[current, ['A', 'B']], [next, ['C', 'D']], [missing, ['E', 'F']]] as const) for (const id of ids) addItem(version, { id, title: id, priority: 'P1', doneCriterion: `${id} works` });
      writeRoster(root, { version: current, cells: ['B', 'A'], by: 'OP', nowMs: Date.now() });
      const policy = loadFleetConductorPolicy();
      const live = liveDeps({ input: { vars: { stateRoot: root, seatState: root } } }, { policy });
      const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
      const read = async (version: string) => {
        rmSync(join(dir, 'conductor.lock'), { force: true });
        const ports = { boards: () => [version], boardList: () => (version === current ? ['A', 'B'] : version === next ? ['C', 'D'] : ['E', 'F']).map(id => ({ id, title: id, status: 'yellow', priority: 'P1', doneCriterion: `${id} works`, contract: simCellContract(id) })),
          throughput: () => ({ lands: 0, target: 1 }), hosts: () => ['sim-host'], preemptible: () => true,
          accountPin: () => ({ account: null, why: 'sim' }), crossStatus: () => new Map(), roster: live.ports.roster } as unknown as ConductorPorts;
        await nodeRead({ dir, now: new Date(), policy, ports, runId: `sim-${version}` });
        return JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8')) as { candidates: { id: string; rosterRank?: number }[] };
      };
      const before = await read(current);
      assert.deepEqual(before.candidates.map(c => c.id), ['B', 'A']);
      assert.equal(runWorkRosterCli(['D', 'C'], { version: next, hqOverride: true }), 0);
      const after = await read(current);
      assert.deepEqual(after.candidates.map(c => c.id), ['B', 'A'], 'C1: next roster must not replace working rank');
      assert.deepEqual(after.candidates.map(c => c.rosterRank), [0, 1]);
      const messages: unknown[] = [];
      const log = console.log;
      try { console.log = (...args: unknown[]) => { messages.push(args[0]); }; assert.equal(runWorkRosterCli([], { version: current, json: true }), 0); }
      finally { console.log = log; }
      assert.deepEqual(JSON.parse(String(messages[0])).cells, ['B', 'A'], 'explicit version output');
      const absent = await read(missing);
      assert.ok(absent.candidates.every(c => c.rosterRank === undefined), 'E1: no roster means no rank');
      const events = readFileSync(join(dir, 'events.jsonl'), 'utf8');
      assert.ok(events.includes('roster missing or unreadable for working board'), 'E1: missing roster reason recorded');
      const moved = await read(next);
      assert.deepEqual(moved.candidates.map(c => c.id), ['D', 'C'], 'U1: next board uses prepared rank');
      assert.deepEqual(moved.candidates.map(c => c.rosterRank), [0, 1]);
      ctx.recorder.event('roster-version-rank', { before: before.candidates, after: after.candidates, moved: moved.candidates });
      return { ok: true };
    } finally {
      if (previous === undefined) resetElanousConfigDir(); else setElanousConfigDir(previous, source);
      if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState;
      if (isolated) rmSync(isolated, { recursive: true, force: true });
    }
  },
}];
