// FLEET-GOAL-HOLD-DOOR — Explicit goal hold door excludes held goals, reports reason/owner, rejects missing expiry, and auto-releases when condition or expiry is met
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Command } from 'commander';
import { registerAutopilotGoalCommands } from '../../../cli/autopilot-goal-cli.js';
import {
  addGoalHold,
  GOAL_HOLDS_FILE,
  loadFleetConductorPolicy,
  nodePlace,
  placeHolds,
  readGoalHolds,
  readLedger,
  type ConductorDeps,
  type GoalRow,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { simCellContract } from './cell-contract.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const AT = Date.parse('2026-12-22T00:00:00.000Z');
const iso = (min: number) => new Date(AT + min * 60_000).toISOString();

function makeGoal(id: string, extra: Partial<GoalRow> = {}): GoalRow {
  return {
    id,
    title: id,
    done: 'done',
    version: '0.0.7',
    kind: 'implement',
    world: 'fleet',
    priority: 'P0',
    route: 'goal',
    why: '',
    status: 'verified',
    at: iso(0),
    attempts: 0,
    triedHosts: [],
    files: [`docs/${id}.md`],
    goal: `${id} — implement\n\nTask: x\n\n${contractDocumentBlock(simCellContract(id))}\n`,
    ...extra,
  } as unknown as GoalRow;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FLEET-GOAL-HOLD-DOOR',
    title: 'Explicit goal hold door excludes held goals, reports reason/owner, rejects missing expiry, and auto-releases when condition or expiry is met',
    async run(ctx) {
      try {
        const dir = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor');
        mkdirSync(dir, { recursive: true });
        const p = loadFleetConductorPolicy();
        const sent: string[] = [];
        let landedFix = false;
        let installedSha = '000000000000';

        const goals: Record<string, GoalRow> = {
          'CELL-UNRELATED': makeGoal('CELL-UNRELATED'),
          'CELL-HELD-BY-ID': makeGoal('CELL-HELD-BY-ID'),
          'CELL-HELD-BY-CLASS': makeGoal('CELL-HELD-BY-CLASS', { cls: 'environment' }),
          'CELL-HELD-BY-TIME': makeGoal('CELL-HELD-BY-TIME'),
          'CELL-HELD-BY-EXPIRY': makeGoal('CELL-HELD-BY-EXPIRY'),
        };
        writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
        writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));

        const d = {
          dir,
          runId: 'sim',
          now: new Date(AT),
          policy: {
            ...p,
            placement: { ...p.placement, hostBatchesMax: 100, hostCoresPerBatch: 1, batchGoalsMax: 10 },
            yield: { ...p.yield, explorationShare: 0, subagentShare: 0 },
          },
          ports: {
            hosts: () => ['sim-host'],
            preemptible: () => false,
            batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }),
            accountPin: () => ({ account: null, host: '', why: 'sim' }),
            prView: () => null,
            crossStatus: () => new Map(landedFix ? [['CELL-FIX-PREREQ', 'green']] : []),
            mainSubjectsRead: () => [],
            installedVersions: (_host: string) => ({
              good: null,
              current: { sha: installedSha, root: '/opt/elanous', home: '/opt' },
              other: null,
            }),
            launch: (_h: string, _b: string, rows: readonly { id: string }[]) => {
              sent.push(...rows.map(g => g.id));
              return { ok: true, detail: 'sim' };
            },
          },
        } as unknown as ConductorDeps;

        // 1. Holds without an expiry are rejected.
        const rejected = addGoalHold(d, {
          cell: 'CELL-UNRELATED',
          why: 'should be rejected',
          owner: 'TC',
          release: { kind: 'at', at: iso(10) },
          expiresAt: '',
        });
        assert.equal(rejected.ok, false, 'hold without expiry must be rejected');

        // Also verify a malformed hold written directly to goal-holds.json is rejected on tick.
        writeFileSync(join(dir, GOAL_HOLDS_FILE), JSON.stringify({
          holds: [{ id: 'bad-no-expiry', cell: 'CELL-UNRELATED', why: 'raw missing expiry', owner: 'TC', release: { kind: 'at', at: iso(10) } }],
        }));

        // 2. Register valid holds: by cell id (cell-landed), by failureClass (installed-commit), by time (at), and by expiry.
        const h1 = addGoalHold(d, {
          id: 'hold-cell-id',
          cell: 'CELL-HELD-BY-ID',
          why: 'waiting for CELL-FIX-PREREQ to land',
          owner: 'TRAIN-MANAGER',
          release: { kind: 'cell-landed', cell: 'CELL-FIX-PREREQ' },
          expiresAt: iso(120),
        });
        const h2 = addGoalHold(d, {
          id: 'hold-failure-class',
          failureClass: 'environment',
          why: 'waiting for missing dependency fix commit',
          owner: 'TC',
          release: { kind: 'installed-commit', sha: 'deadbeef1234' },
          expiresAt: iso(120),
        });
        const h3 = addGoalHold(d, {
          id: 'hold-time',
          cell: 'CELL-HELD-BY-TIME',
          why: 'scheduled maintenance window',
          owner: 'DSP',
          release: { kind: 'at', at: iso(20) },
          expiresAt: iso(120),
        });
        const h4 = addGoalHold(d, {
          id: 'hold-expiry',
          cell: 'CELL-HELD-BY-EXPIRY',
          why: 'temporary hold until expiry',
          owner: 'GUARDIAN',
          release: { kind: 'cell-landed', cell: 'NEVER-LANDS' },
          expiresAt: iso(30),
        });
        assert.equal(h1.ok && h2.ok && h3.ok && h4.ok, true, 'valid holds with expiry must be accepted');

        const tick = (min: number) => nodePlace({ ...d, now: new Date(AT + min * 60_000) });
        const events = () => readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { kind: string; holds?: ReturnType<typeof placeHolds> });

        // Tick 1 (min 1): only CELL-UNRELATED is placed; all 4 held goals remain verified; place-tick holds reports each reason and owner.
        tick(1);
        assert.deepEqual(sent, ['CELL-UNRELATED'], 'only unrelated goal is placed while holds are active');
        const tick1Holds = events().filter(e => e.kind === 'place-tick').at(-1)?.holds ?? [];
        ctx.recorder.event('tick1', { sent: [...sent], holds: tick1Holds });
        assert.deepEqual(
          tick1Holds.filter(h => h.code === 'goal-hold').map(h => [h.why, h.owner, h.goals]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
          [
            ['scheduled maintenance window', 'DSP', 1],
            ['temporary hold until expiry', 'GUARDIAN', 1],
            ['waiting for CELL-FIX-PREREQ to land', 'TRAIN-MANAGER', 1],
            ['waiting for missing dependency fix commit', 'TC', 1],
          ],
          'place-tick holds reports reason and owner for every held goal',
        );
        assert.equal(readLedger(d).goals['CELL-HELD-BY-ID']!.status, 'verified');

        // Tick 2 (min 5): cell-landed condition met -> CELL-HELD-BY-ID returns and is placed.
        landedFix = true;
        tick(5);
        assert.deepEqual(sent, ['CELL-UNRELATED', 'CELL-HELD-BY-ID'], 'cell-landed hold releases on next tick');

        // Tick 3 (min 10): installed-commit condition met -> CELL-HELD-BY-CLASS returns and is placed.
        installedSha = 'deadbeef1234567890';
        tick(10);
        assert.deepEqual(sent, ['CELL-UNRELATED', 'CELL-HELD-BY-ID', 'CELL-HELD-BY-CLASS'], 'installed-commit hold releases on next tick');

        // Tick 4 (min 20): time release condition met -> CELL-HELD-BY-TIME returns and is placed.
        tick(20);
        assert.deepEqual(sent, ['CELL-UNRELATED', 'CELL-HELD-BY-ID', 'CELL-HELD-BY-CLASS', 'CELL-HELD-BY-TIME'], 'time hold releases on next tick');

        // Tick 5 (min 30): expiry met -> CELL-HELD-BY-EXPIRY returns and is placed.
        tick(30);
        assert.deepEqual(sent, ['CELL-UNRELATED', 'CELL-HELD-BY-ID', 'CELL-HELD-BY-CLASS', 'CELL-HELD-BY-TIME', 'CELL-HELD-BY-EXPIRY'], 'expired hold releases on next tick');

        // Finding 10: two holds with the same owner and why keep distinct id and door in place-tick.
        const lAfter5 = readLedger(d);
        lAfter5.goals['CELL-DUP-1'] = makeGoal('CELL-DUP-1');
        lAfter5.goals['CELL-DUP-2'] = makeGoal('CELL-DUP-2');
        writeFileSync(join(dir, 'ledger.json'), JSON.stringify(lAfter5));
        assert.equal(addGoalHold({ ...d, now: new Date(AT + 31 * 60_000) }, {
          id: 'hold-dup-1',
          cell: 'CELL-DUP-1',
          why: 'shared reason',
          owner: 'TC',
          release: { kind: 'cell-landed', cell: 'FIX-DUP-1' },
          expiresAt: iso(90),
        }).ok, true);
        assert.equal(addGoalHold({ ...d, now: new Date(AT + 31 * 60_000) }, {
          id: 'hold-dup-2',
          cell: 'CELL-DUP-2',
          why: 'shared reason',
          owner: 'TC',
          release: { kind: 'installed-commit', sha: 'cafebabe12345678', host: 'hold-probe-host' },
          expiresAt: iso(90),
        }).ok, true);
        tick(31);
        const dupPlaceTick = events().filter(e => e.kind === 'place-tick').at(-1) as { holds?: Array<{ owner?: string; door?: string; why: string }> };
        const dupDoors = (dupPlaceTick.holds ?? []).map(h => h.door ?? '');
        assert.ok(dupDoors.some(door => door.includes('hold-dup-1') && door.includes('land FIX-DUP-1')), `expected hold-dup-1 door in ${JSON.stringify(dupPlaceTick.holds)}`);
        assert.ok(dupDoors.some(door => door.includes('hold-dup-2') && door.includes('install cafebabe1234')), `expected hold-dup-2 door in ${JSON.stringify(dupPlaceTick.holds)}`);

        // Finding 9: lookup errors keep the hold active and do not block unrelated goals.
        const lBeforeFault = readLedger(d);
        lBeforeFault.goals['CELL-UNRELATED-2'] = makeGoal('CELL-UNRELATED-2');
        writeFileSync(join(dir, 'ledger.json'), JSON.stringify(lBeforeFault));
        nodePlace({
          ...d,
          now: new Date(AT + 32 * 60_000),
          ports: {
            ...d.ports,
            crossStatus: () => { throw new Error('board down'); },
            mainSubjectsRead: () => { throw new Error('git log down'); },
            installedVersions: (host: string) => {
              if (host === 'hold-probe-host') throw new Error('host down');
              return { good: null, current: { sha: installedSha, root: '/opt/elanous', home: '/opt' }, other: null };
            },
          },
        } as unknown as ConductorDeps);
        assert.ok(sent.includes('CELL-UNRELATED-2'), 'unrelated goal must still be placed when hold lookup throws');
        assert.equal(readGoalHolds(d).map(h => h.id).sort().join(','), 'hold-dup-1,hold-dup-2', 'holds must stay active on lookup error');

        // Finding 11: removeGoalHold is wired to `autopilot goal release-hold <id>`.
        const cliOut: string[] = [];
        const cliErr: string[] = [];
        const program = new Command().exitOverride();
        registerAutopilotGoalCommands(program, { conductorDir: () => dir, out: { log: l => cliOut.push(l), error: e => cliErr.push(e) } });
        await program.parseAsync(['node', 'eln', 'autopilot', 'goal', 'release-hold', 'hold-dup-1']);
        assert.deepEqual(cliErr, []);
        assert.ok(cliOut.some(l => l.includes('hold-dup-1 → released')), `expected CLI release output, got ${JSON.stringify(cliOut)}`);
        tick(33);
        assert.ok(sent.includes('CELL-DUP-1'), 'goal released via CLI must be placed on next tick');
        assert.ok(!sent.includes('CELL-DUP-2'), 'remaining hold must still hold CELL-DUP-2');

        // Finding 8: concurrent addGoalHold during applyGoalHolds is serialized and not lost.
        const concDir = join(ctx.universeRoot, 'concurrent-holds');
        mkdirSync(concDir, { recursive: true });
        writeFileSync(join(concDir, 'ledger.json'), JSON.stringify({
          goals: { 'CELL-CONC-OLD': makeGoal('CELL-CONC-OLD'), 'CELL-CONC-FREE': makeGoal('CELL-CONC-FREE') },
          batches: {},
          pregates: {},
        }));
        writeFileSync(join(concDir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));
        const concDeps = { ...d, dir: concDir, now: new Date(AT) } as unknown as ConductorDeps;
        assert.equal(addGoalHold(concDeps, {
          id: 'hold-conc-old',
          cell: 'CELL-CONC-OLD',
          why: 'waiting for FIX-CONC',
          owner: 'TC',
          release: { kind: 'cell-landed', cell: 'FIX-CONC' },
          expiresAt: iso(90),
        }).ok, true);
        let childExit: Promise<number | null> | null = null;
        const graphNodesMod = resolve(import.meta.dir, '../../../kit/fleet-conductor/graph-nodes.ts');
        const doneFlag = join(concDir, 'child-done.flag');
        nodePlace({
          ...concDeps,
          now: new Date(AT + 5 * 60_000),
          ports: {
            ...d.ports,
            crossStatus: () => {
              const script = `import { writeFileSync } from 'node:fs'; import { addGoalHold } from ${JSON.stringify(graphNodesMod)}; const r = addGoalHold({ dir: ${JSON.stringify(concDir)}, now: new Date(${AT + 5 * 60_000}) }, { id: 'hold-conc-new', cell: 'CELL-CONC-FREE', why: 'concurrent add', owner: 'TC', release: { kind: 'at', at: ${JSON.stringify(iso(100))} }, expiresAt: ${JSON.stringify(iso(120))} }); if (!r.ok) process.exit(2); writeFileSync(${JSON.stringify(doneFlag)}, '1');`;
              const child = spawn(process.execPath, ['-e', script], { stdio: 'ignore' });
              childExit = new Promise(res => child.once('exit', code => res(code)));
              const deadline = Date.now() + 1500;
              while (Date.now() < deadline && !existsSync(doneFlag)) { /* if unlocked, child finishes addGoalHold before applyGoalHolds overwrites */ }
              return new Map([['FIX-CONC', 'green']]);
            },
          },
        } as unknown as ConductorDeps);
        assert.equal(await childExit, 0, 'concurrent addGoalHold child must exit 0');
        assert.ok(readGoalHolds({ dir: concDir }).some(h => h.id === 'hold-conc-new'), 'concurrent addGoalHold must not be lost during applyGoalHolds');

        ctx.recorder.event('simkit.metric', { tasks: 5, completed: 5, hints: 0, calls: 5, costUsd: 0, timeMs: 5 });
        return { ok: true };
      } catch (e) {
        return simWorldFailure(e instanceof Error ? e.message : String(e), e instanceof Error ? e.message : String(e));
      }
    },
  },
];
