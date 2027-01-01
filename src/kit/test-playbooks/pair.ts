import { randomUUID } from 'node:crypto';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openTestMachines, type TestMachine } from '../test-machines/index.js';
import { codeRevision } from '../../version/code-revision.js';
import { PlaybookRunner } from './runner.js';
import { loadPlaybook } from './store.js';
import type { PlaybookRunnerOptions, RunRow, StepEvent, TestPlaybook } from './types.js';

/** A missing event is not a successful step. Keep the original observations as evidence. */
export type PairCell = {
  state: 'ok' | 'wrong' | 'not-measured';
  seconds: number | null;
  expected?: unknown;
  seen?: unknown;
  reason?: string;
};
export type PairStep = { step: string; windows: PairCell; mac: PairCell };
export type PairComparison = {
  steps: PairStep[];
  verdict: 'same' | 'different' | 'not comparable';
  reason: string;
};

function cell(events: StepEvent[], step: string): PairCell {
  const matches = events.filter(event => event.step === step);
  if (matches.length !== 1) return { state: 'not-measured', seconds: null, reason: matches.length ? 'duplicate step events' : 'step not looked at' };
  const event = matches[0]!;
  if (!['ok', 'wrong', 'not-measured'].includes(event.state) || !Number.isFinite(event.seconds) || event.seconds < 0) {
    return { state: 'not-measured', seconds: null, reason: 'invalid step event' };
  }
  return { state: event.state, seconds: event.seconds,
    ...(event.expected !== undefined ? { expected: event.expected } : {}),
    ...(event.seen !== undefined ? { seen: event.seen } : {}),
    ...(event.says ? { reason: event.says } : {}) };
}

/** Compare retained events, not inferred results. This does not reserve or start machines. */
export function comparePair(playbook: TestPlaybook, windows: { run: RunRow; steps: StepEvent[] }, mac: { run: RunRow; steps: StepEvent[] }): PairComparison {
  const steps = playbook.steps.map(({ id }) => ({ step: id, windows: cell(windows.steps, id), mac: cell(mac.steps, id) }));
  const result = (verdict: PairComparison['verdict'], reason: string): PairComparison => ({ steps, verdict, reason });
  if (windows.run.playbook !== playbook.id || mac.run.playbook !== playbook.id) return result('not comparable', 'runs do not belong to this playbook');
  if (!/^[0-9a-f]{7,40}$/i.test(windows.run.commit) || windows.run.commit !== mac.run.commit) return result('not comparable', 'commits are missing or differ');
  for (const row of steps) {
    if (row.windows.state === 'wrong' && row.mac.state === 'ok') return result('different', `${row.step}: Windows wrong, Mac ok`);
    if (row.mac.state === 'wrong' && row.windows.state === 'ok') return result('different', `${row.step}: Mac wrong, Windows ok`);
  }
  const incomplete = steps.find(row => row.windows.state !== 'ok' || row.mac.state !== 'ok');
  if (incomplete) return result('not comparable', `${incomplete.step}: Windows ${incomplete.windows.state}, Mac ${incomplete.mac.state}`);
  if (!steps.length || windows.run.state !== 'ok' || mac.run.state !== 'ok') return result('not comparable', `run states: Windows ${windows.run.state}, Mac ${mac.run.state}`);
  return result('same', 'every step measured ok on both systems');
}

export async function runPair(runner: PlaybookRunner, id: string, options: { commit?: string; inputs?: Record<string, unknown> } = {}) {
  const playbook = loadPlaybook(id, runner.root).playbook;
  if (!['mac', 'windows'].every(kind => playbook.machines.includes(kind))) throw new Error('both requires a recipe supporting mac and windows');
  const commit = options.commit ?? codeRevision(runner.root) ?? 'unknown';
  if (!/^[0-9a-f]{7,40}$/i.test(commit)) throw new Error(`not comparable: expected a fixed commit, observed ${commit}`);
  // Keep the same injected outside world as the caller, but hand the two already
  // reserved rows to the runner. No step or app starts until both are held.
  const original = (runner as unknown as { options: PlaybookRunnerOptions }).options;
  const registry = openTestMachines({ root: runner.stateRoot, clock: runner.now });
  const acquire = original.acquireMachine ?? ((ask: { kind: string; purpose: string; asker: string }) => registry.acquire(ask));
  const release = original.releaseMachine ?? ((machine: string, asker: string) => { registry.release(machine, asker); });
  const reserved: Partial<Record<'mac' | 'windows', TestMachine>> = {};
  try {
    for (const kind of ['windows', 'mac'] as const) {
      const got = acquire({ kind, purpose: playbook.area, asker: runner.by });
      if (!got) throw new Error(`not comparable: no free ${kind} test machine; no runs started`);
      reserved[kind] = got.row;
    }
    const paired = new PlaybookRunner({ ...original, root: runner.root, stateRoot: runner.stateRoot, now: runner.now, by: runner.by,
      acquireMachine: ({ kind }) => { const row = reserved[kind as 'mac' | 'windows']; return row ? { row, reason: 'reserved for pair', lease: null } : null; },
      releaseMachine: () => {},
    });
    const results = await Promise.allSettled(['windows', 'mac'].map(kind => paired.run(id, { kind, commit, inputs: options.inputs })));
    const read = (index: number, kind: string): { run: RunRow; steps: StepEvent[]; log?: string[]; error?: string } => {
      const result = results[index]!;
      if (result.status === 'rejected') return { run: { id: '', playbook: id, commit, state: 'lost' } as RunRow, steps: [] as StepEvent[], error: `${kind} run failed: ${String(result.reason)}` };
      try { return { ...paired.show(result.value.id), run: result.value, error: undefined }; }
      catch (error) { return { run: result.value, steps: [] as StepEvent[], error: `${kind} evidence unavailable: ${String(error)}` }; }
    };
    const windows = read(0, 'Windows'), mac = read(1, 'Mac');
    const comparison = comparePair(playbook, windows, mac);
    const errors = [windows.error, mac.error].filter(Boolean);
    if (errors.length) { comparison.verdict = 'not comparable'; comparison.reason = errors.join('; '); }
    if (comparison.verdict === 'not comparable') {
      const details = [windows, mac].flatMap((side, i) => side.run.state !== 'ok' && side.run.state !== 'wrong' ? [`${i ? 'Mac' : 'Windows'}: ${'log' in side ? (side.log as string[]).at(-1) ?? side.run.state : side.error ?? side.run.state}`] : []);
      if (details.length) comparison.reason += `; ${details.join('; ')}`;
    }
    const record = { schema: 'playbook-pair-run@1', id: `pair-${randomUUID()}`, playbook: id, commit, windows: windows.run.id || null, mac: mac.run.id || null, ...comparison };
    const dir = join(runner.stateRoot, 'test-playbooks', 'pair-runs'); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${record.id}.json`), `${JSON.stringify(record, null, 2)}\n`, { flag: 'wx' });
    return record;
  } finally {
    for (const kind of ['windows', 'mac'] as const) if (reserved[kind]) release(reserved[kind]!.id, runner.by);
  }
}

type Machine = {
  id: string;
  kind?: string;
  platform?: string;
  free?: boolean;
  available?: boolean;
  state?: string;
};

type Run = {
  id: string;
  state: string;
  commit?: string;
};

type Step = Record<string, unknown>;

export type PlaybookPairRecord = {
  id: string;
  playbook: string;
  commit: string;
  machines: { mac: string; windows: string };
  runs: { mac: string; windows: string };
  steps: Array<{ step: string; mac: string; windows: string }>;
  verdict: 'pass' | 'fail';
  createdAt: string;
  path: string;
};

export type PlaybookPairOptions = {
  commit?: string;
  inputs?: Record<string, unknown>;
  stateRoot?: string;
};

function isFree(machine: Machine): boolean {
  return machine.free === true || machine.available === true || machine.state === 'free';
}

function isKind(machine: Machine, kind: 'mac' | 'windows'): boolean {
  const value = `${machine.kind ?? ''} ${machine.platform ?? ''}`.toLowerCase();
  return value.includes(kind);
}

function stepRows(value: unknown): Step[] {
  if (!value || typeof value !== 'object') return [];
  const record = value as Record<string, unknown>;
  for (const key of ['steps', 'events']) {
    if (Array.isArray(record[key])) return record[key].filter((item): item is Step => Boolean(item && typeof item === 'object'));
  }
  return [];
}

function stepName(step: Step, index: number): string {
  for (const key of ['step', 'name', 'id']) {
    if (typeof step[key] === 'string' && step[key]) return step[key] as string;
  }
  return `step-${index + 1}`;
}

function stepState(step: Step): string {
  if (typeof step.state === 'string') return step.state;
  if (step.ok === true) return 'passed';
  if (step.ok === false) return 'failed';
  return 'unknown';
}

function runPassed(run: Run): boolean {
  return ['ok', 'pass', 'passed', 'success', 'succeeded', 'completed'].includes(run.state.toLowerCase());
}

function writeRecord(record: Omit<PlaybookPairRecord, 'path'>, stateRoot: string): PlaybookPairRecord {
  const dir = join(stateRoot, 'test-playbooks', 'pairs');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${record.id}.json`);
  const temporary = `${path}.tmp`;
  writeFileSync(temporary, `${JSON.stringify({ ...record, path }, null, 2)}\n`, 'utf8');
  renameSync(temporary, path);
  return { ...record, path };
}

/** Run one checked playbook against a free Mac and Windows system and write one pair receipt. */
export async function runPlaybookPair(runner: PlaybookRunner, playbook: string, options: PlaybookPairOptions = {}): Promise<PlaybookPairRecord> {
  const machines = runner.listMachines() as unknown as Machine[];
  const free = machines.filter(isFree);
  const mac = free.find(machine => isKind(machine, 'mac'));
  const windows = free.find(machine => isKind(machine, 'windows'));
  if (!mac || !windows) {
    const missing = [!mac ? 'mac' : '', !windows ? 'windows' : ''].filter(Boolean).join(', ');
    throw new Error(`PAIR_MACHINE_UNAVAILABLE: need free ${missing}; no machine was reserved`);
  }

  const pairId = `pair-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const commit = options.commit;
  const runOptions = { inputs: options.inputs, commit };
  const [macRun, windowsRun] = await Promise.all([
    runner.run(playbook, { ...runOptions, machine: mac.id, kind: 'mac' }),
    runner.run(playbook, { ...runOptions, machine: windows.id, kind: 'windows' }),
  ]) as [Run, Run];
  const resolvedCommit = macRun.commit ?? windowsRun.commit ?? commit ?? 'unknown';
  if (windowsRun.commit && windowsRun.commit !== resolvedCommit) {
    throw new Error(`PAIR_COMMIT_MISMATCH: mac=${resolvedCommit} windows=${windowsRun.commit}`);
  }

  const macDetails = runner.show(macRun.id);
  const windowsDetails = runner.show(windowsRun.id);
  const macSteps = stepRows(macDetails);
  const windowsSteps = stepRows(windowsDetails);
  const names = [...new Set([...macSteps, ...windowsSteps].map((step, index) => stepName(step, index)))];
  const steps = names.map(name => ({
    step: name,
    mac: stepState(macSteps.find((step, index) => stepName(step, index) === name) ?? {}),
    windows: stepState(windowsSteps.find((step, index) => stepName(step, index) === name) ?? {}),
  }));

  const record = {
    id: pairId,
    playbook,
    commit: resolvedCommit,
    machines: { mac: mac.id, windows: windows.id },
    runs: { mac: macRun.id, windows: windowsRun.id },
    steps,
    verdict: runPassed(macRun) && runPassed(windowsRun) ? 'pass' as const : 'fail' as const,
    createdAt: new Date().toISOString(),
  };
  return writeRecord(record, options.stateRoot ?? join(process.cwd(), '.elanous'));
}
