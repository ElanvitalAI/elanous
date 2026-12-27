import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { addItem } from '../../../release-loop/checklist.js';
import { writeRoster } from '../../../kit/work-pull/index.js';
import { runWorkRosterCli } from '../../../kit/work-pull/roster-cli.js';
import { liveDeps, loadFleetConductorPolicy, nodeRead, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

import { tmpdir } from 'node:os';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ROSTER-SET-KEEPS-WORKING-RANK', title: 'Setting the next roster preserves the working release rank',
  async run(ctx) {
    const mainResult = await runMain(ctx);
    if (!mainResult.ok) return mainResult;
    const root = mkdtempSync(join(isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir(), 'roster-rank-pr-'));
    try { return await runPr({ ...ctx, universeRoot: root }); }
    finally { rmSync(root, { recursive: true, force: true }); }
  },
}];

async function runMain(ctx: Parameters<SimWorldScenario['run']>[0]) {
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
      ctx.recorder?.event('roster-version-rank', { before: before.candidates, after: after.candidates, moved: moved.candidates });
      return { ok: true } as const;
    } finally {
      if (previous === undefined) resetElanousConfigDir(); else setElanousConfigDir(previous, source);
      if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState;
      if (isolated) rmSync(isolated, { recursive: true, force: true });
    }

}

async function runPr(ctx: Parameters<SimWorldScenario['run']>[0]): Promise<SimWorldScenarioOutcome> {
    const root = ctx.universeRoot;
    const errors: string[] = [];
    const check = (name: string, expected: unknown, actual: unknown) => {
      if (JSON.stringify(expected) !== JSON.stringify(actual)) errors.push(`${name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
    };
    const live = liveDeps({ input: { vars: { stateRoot: root, seatState: root } } });
    const port = live.ports.roster!;
    let working = '0.4.24';
    const cell = (id: string) => ({ id, title: id, status: 'yellow', priority: 'P1', doneCriterion: `${id} works`, dispatchKind: 'code', contract: simCellContract(id) });
    const boards: Record<string, ReturnType<typeof cell>[]> = {
      '0.4.24': [cell('B'), cell('A')], '0.4.25': [cell('D'), cell('C')], '0.4.23': [cell('A'), cell('B')],
    };
    const ports = {
      roster: port, boards: () => [working], boardList: (v: string) => boards[v] ?? [],
      nextBoards: () => [], boardDedup: () => ({ mainLog: '', openPrCells: new Set<string>() }),
      throughput: () => ({ lands: 0, target: 30 }), hosts: () => ['sim-host'],
      batchHost: (hostname: string) => ({ hostname, totalRamMb: 262144, freeRamMb: 262144, cpus: 64 }),
    } as unknown as ConductorPorts;
    const d = { ...live, ports, policy: { ...live.policy, board: { ...live.policy.board, first: undefined } } };
    mkdirSync(d.dir, { recursive: true });
    writeFileSync(join(d.dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
    const tick = async () => {
      await nodeRead(d);
      return JSON.parse(readFileSync(join(d.dir, 'candidates.json'), 'utf8')) as { candidates: { id: string; rosterRank?: number }[]; errors: Record<string, string> };
    };
    const ranked = (r: Awaited<ReturnType<typeof tick>>) => r.candidates.map(c => [c.id, c.rosterRank ?? null]);
    writeRoster(root, { version: '0.4.24', cells: ['A', 'B'], by: 'OP', nowMs: 1 });
    check('before', ['A', 'B'], port('0.4.24'));
    check('working tick before', [['A', 0], ['B', 1]], ranked(await tick()));
    writeRoster(root, { version: '0.4.25', cells: ['C', 'D'], by: 'OP', nowMs: 2 });
    check('C1 working rank', ['A', 'B'], port('0.4.24'));
    check('C1 working tick after next roster', [['A', 0], ['B', 1]], ranked(await tick()));
    check('U1 next rank', ['C', 'D'], port('0.4.25'));
    check('E1 missing rank', undefined, port('0.4.23'));
    working = '0.4.25';
    check('U1 transitioned tick', [['C', 0], ['D', 1]], ranked(await tick()));
    working = '0.4.23';
    const missing = await tick();
    check('E1 no candidate ranks', [['A', null], ['B', null]], ranked(missing).sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
    check('E1 reason', 'no roster for working version 0.4.23', missing.errors.roster);
    const old = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    const state = process.env.ELANOUS_STATE_DIR;
    const log = console.log; const lines: string[] = [];
    try {
      setElanousConfigDir(root, 'flag'); process.env.ELANOUS_STATE_DIR = root;
      console.log = (...args: unknown[]) => { lines.push(args.map(String).join(' ')); };
      runWorkRosterCli([], { version: '0.4.24', json: true });
      check('requested output', '0.4.24', JSON.parse(lines[0] ?? 'null')?.version);
      check('requested cells', ['A', 'B'], JSON.parse(lines[0] ?? 'null')?.cells);
    } finally {
      console.log = log;
      if (state === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = state;
      if (old) setElanousConfigDir(old, source); else resetElanousConfigDir();
    }
    return errors.length ? { ok: false, reason: 'roster rank', diff: errors.join('\u2028') } : { ok: true };

}
