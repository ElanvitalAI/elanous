import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ts from 'typescript';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { listChecklist } from '../../../release-loop/checklist.js';
import { failures, recordFailure, promoteRepeatFailures, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import type { ChecklistAddInput } from '../../../release-loop/checklist.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'IMMUNE-FAILURE-TO-STRUCT-P0',
  title: 'Repeated failures raise one structural P0 cell',
  async run(ctx) {
    const root = ctx.universeRoot;
    const board = new Map<string, ChecklistAddInput>();
    const register = (_version: string, cell: ChecklistAddInput) => { board.set(cell.id, cell); };
    const count = opsNumber('failure-inbox.yaml#repeat_structural_min', root);
    let id = '';
    for (let i = 0; i < count; i++) id = recordFailure('Synthetic repeated failure', { kind: 'test', ref: 'sim-target' }, root, i + 1);
    const first = promoteRepeatFailures(root, 100, register);
    recordFailure('Synthetic repeated failure', { kind: 'test', ref: 'sim-target' }, root, 101);
    const second = promoteRepeatFailures(root, 102, register);
    const row = failures(root).find(r => r.id === id);
    const cell = [...board.values()][0];
    const actual = { rows: failures(root).length, cells: board.size, first: first.length, second: second.length,
      priority: cell?.priority, verdict: row?.verdict, linked: row?.structCell === cell?.id };
    ctx.recorder.event('repeat-to-struct', actual);
    const added = await exercisePromises(ctx);
    if (added) return added;
    const testFile = fileURLToPath(new URL('./immune-failure-to-struct-p0.test.ts', import.meta.url));
    const configFile = fileURLToPath(new URL('../../../elanous-config-dir.ts', import.meta.url));
    const program = ts.createProgram([testFile, configFile], {
      noEmit: true, noResolve: true, skipLibCheck: true, strict: true,
      module: ts.ModuleKind.Preserve, moduleResolution: ts.ModuleResolutionKind.Bundler, target: ts.ScriptTarget.ESNext,
    });
    const source = program.getSourceFile(testFile);
    if (!source || !program.getSourceFile(configFile)) return simWorldFailure('typecheck source missing', testFile);
    const typeErrors = program.getSemanticDiagnostics(source).filter(diagnostic => diagnostic.code === 2345);
    ctx.recorder.event('test-ts2345-count', { count: typeErrors.length });
    if (typeErrors.length !== 0) return simWorldFailure('test TS2345', typeErrors.map(d => ts.flattenDiagnosticMessageText(d.messageText, ' ')).join('; '));
    return actual.rows === 1 && actual.cells === 1 && actual.first === 1 && actual.second === 0 &&
      actual.priority === 'P0' && actual.verdict === 'STRUCTURAL' && actual.linked === true
      ? { ok: true } : simWorldFailure('repeat-to-struct mismatch', JSON.stringify(actual));
  },
}];

// Run the recovery loop separately from the original threshold check: this board is the real local register.
async function exercisePromises(ctx: Parameters<SimWorldScenario['run']>[0]) {
  const root = join(ctx.universeRoot, 'recovery-loop');
  mkdirSync(root, { recursive: true });
  const prior = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
  const state = process.env.ELANOUS_STATE_DIR, stateSource = process.env.ELANOUS_STATE_DIR_SOURCE;
  const check = (name: string, observed: unknown, expected: unknown) => {
    if (JSON.stringify(observed) !== JSON.stringify(expected))
      throw new Error(`${name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
  };
  try {
    process.env.ELANOUS_STATE_DIR = root;
    process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
    setElanousConfigDir(root, 'flag');
    const now = Date.parse('2026-12-24T00:00:00Z');
    const report = { kind: 'other' as const, ref: 'sim-target' };
    const line = 'Synthetic failure regression';
    const id = recordFailure(line, report, root, now);
    const sweep = (at: number) => sweepFailures(root, at, { brain: async () => 'P0 long STRUCTURAL' });
    await sweep(now + 1000);
    const row = () => failures(root).find(r => r.id === id)!;
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
    const goal = readLedger({ dir }).goals[row().goalId!];
    check('classification', [row().id, row().verdict, row().owner, row().priority], [id, 'STRUCTURAL', 'RECOVERY', 'P0']);
    check('repair handoff', [row().goalId, row().cell, goal?.why], ['FU-RECOVERY-' + id, 'FU-RECOVERY-' + id, 'failure-inbox ' + id]);
    if (!goal) throw new Error('repair goal: expected goal, observed none');
    const items = () => listChecklist(goal.version).items;
    check('initial local register', items().map(c => [c.id, c.priority, c.status]), [[row().cell, 'P0', 'yellow']]);
    const again = recordFailure(line, report, root, now + 2000);
    await sweep(now + 3000);
    check('second signature merges', [again, failures(root).length, row().count, items().length], [id, 1, 2, 1]);
    const min = opsNumber('failure-inbox.yaml#repeat_structural_min', root);
    for (let n = 2; n < min; n++) recordFailure(line, report, root, now + 4000 + n);
    await sweep(now + 5000);
    check('repeat promoted existing local cell', [row().structCell, row().verdict, items().length, items()[0]?.priority], [row().cell, 'STRUCTURAL', 1, 'P0']);
    check('threshold keeps the original failure and one linked P0',
      [failures(root).map(r => [r.id, r.count]), items().map(c => [c.id, c.priority]), row().structCell],
      [[[id, min]], [[goal.id, 'P0']], goal.id]);
    const extra = recordFailure(line, report, root, now + 5500);
    await sweep(now + 5600);
    check('repeat after promotion creates no duplicate',
      [extra, failures(root).length, row().count, row().structCell, items().map(c => c.id)],
      [id, 1, min + 1, goal.id, [goal.id]]);
    // The conductor and merge observer are external to the inbox. Supply their landed PR facts, not the close result.
    const pr = 12345;
    const ledger = readLedger({ dir });
    ledger.goals[goal.id] = { ...ledger.goals[goal.id]!, status: 'placed', pr };
    writeJsonAtomic(join(dir, 'ledger.json'), ledger);
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    writeFileSync(join(root, 'land-graph', 'cell-link-state.json'), JSON.stringify({ done: { [pr]: {} } }));
    mkdirSync(join(root, 'loop-agents', 'judge-butler'), { recursive: true });
    writeFileSync(join(root, 'loop-agents', 'judge-butler', 'pr-facts.json'), '{}');
    await sweep(now + 6000);
    check('landing closes failure and FU cell', [row().status, row().proof, items()[0]?.status, items()[0]?.evidence],
      ['closed', `PR merged #${pr}`, 'done', `PR merged #${pr}`]);
    ctx.recorder.event('recovery-loop', { id, cell: row().cell, status: row().status, boardStatus: items()[0]?.status });

    // A single failed register device write must not starve another repeated failure (#55102).
    const faultRoot = join(ctx.universeRoot, 'registration-fault');
    const hit = (message: string) => {
      let failure = '';
      for (let n = 0; n < min; n++) failure = recordFailure(message, { kind: 'test', ref: message }, faultRoot, 100 + n);
      return failure;
    };
    const bad = hit('registration failure'), good = hit('another repeated failure');
    const registered = new Map<string, ChecklistAddInput>();
    let broken = true;
    const register = (_version: string, cell: ChecklistAddInput) => {
      if (broken && cell.id === 'FAIL-STRUCT-' + bad) throw new Error('register unavailable');
      registered.set(cell.id, cell);
    };
    const faultSweep = async (at: number) => {
      let calls = 0;
      await sweepFailures(faultRoot, at, { register, brain: async () => 'P0 long STRUCTURAL', clock: () => calls++ ? 1e9 : 0 });
    };
    await faultSweep(200);
    const badRow = failures(faultRoot).find(r => r.id === bad);
    const goodRow = failures(faultRoot).find(r => r.id === good);
    check('register failure does not starve next P0', [!!badRow?.error?.includes('register unavailable'), badRow?.structCell ?? null, goodRow?.structCell ?? null, registered.get('FAIL-STRUCT-' + good)?.priority ?? null],
      [true, null, 'FAIL-STRUCT-' + good, 'P0']);
    broken = false;
    await faultSweep(201);
    check('register retry', [failures(faultRoot).find(r => r.id === bad)?.structCell, registered.size], ['FAIL-STRUCT-' + bad, 2]);
    ctx.recorder.event('register-retry', { bad, good, cells: registered.size });
  } catch (error) {
    return simWorldFailure('promise mismatch', String(error));
  } finally {
    if (state === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = state;
    if (stateSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = stateSource;
    resetElanousConfigDir();
    if (prior) setElanousConfigDir(prior, source);
  }
}
