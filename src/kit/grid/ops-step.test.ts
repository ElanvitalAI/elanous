import { afterEach, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { plainWork } from '../../ux-sim/sim-world/fleet/grid-work-envelope.js';
import { captainHere } from './captain-live.js';
import { openTriggerRegistry } from '../../loops/trigger-registry.js';
import { hasOperatingUndoRecord } from '../undo-records/operating.js';
import { envelopeId, parseEnvelope, toBody, type WorkEnvelope } from './envelope.js';
import { defaultStepDoorExecutor, forbiddenStepCategory, hasStepUndo, refuseStepBeforeStart, rehearseChunkOperatingSteps, rehearseOperatingStep, stepUndoExecutor } from './ops-step.js';

const dirs: string[] = [];
const makeTemp = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function baseStepEnvelope(over: Partial<WorkEnvelope> = {}): WorkEnvelope {
  return plainWork({
    kind: 'ops-step',
    do: 'Update switch',
    verb: 'execute',
    gives: 'ops-action',
    done: [{ id: 'D1', text: 'switch updated' }],
    inputs: [],
    write: [],
    result: 'step',
    never: ['Never run without undo'],
    ask: 'Update switch',
    step: {
      door: 'verb-execute',
      action: 'config.set',
      params: { key: 'quietWindow', value: 'on' },
      undo: 'config.restore quietWindow',
      undoTried: true,
    },
    ...over,
  });
}

describe('GRID-EXECUTES-WITH-UNDO: ops-step & captain', () => {
  test('hasStepUndo and refuseStepBeforeStart check undo, sim-tried, allowed door, and all four forbidden categories', () => {
    expect(hasStepUndo('restore')).toBe(true);
    expect(hasStepUndo({ action: 'restore' })).toBe(true);
    expect(hasStepUndo('')).toBe(false);
    expect(hasStepUndo('   ')).toBe(false);
    expect(hasStepUndo({})).toBe(false);
    expect(hasStepUndo(null)).toBe(false);

    expect(refuseStepBeforeStart(baseStepEnvelope())).toBeNull();
    expect(refuseStepBeforeStart(baseStepEnvelope({ step: { door: 'raw-shell', action: 'config.set', undo: 'restore', undoTried: true } }))).toContain('not an allowed door');
    expect(refuseStepBeforeStart(baseStepEnvelope({ step: { door: 'verb-execute', action: 'config.set', undo: '', undoTried: true } }))).toContain('how it is undone');
    expect(refuseStepBeforeStart(baseStepEnvelope({ step: { door: 'verb-execute', action: 'config.set', undo: 'restore', undoTried: false } }))).toContain('not tried in the sim world');

    expect(forbiddenStepCategory({ action: 'record.delete_permanently' }, { do: 'x', ask: 'x' })).toBe('deletes for good');
    expect(forbiddenStepCategory({ action: 'billing.charge' }, { do: 'x', ask: 'x' })).toBe('spends money');
    expect(forbiddenStepCategory({ action: 'customer.send' }, { do: 'x', ask: 'x' })).toBe('sends to a customer');
    expect(forbiddenStepCategory({ action: 'permission.grant' }, { do: 'x', ask: 'x' })).toBe('touches a permission');
    expect(forbiddenStepCategory({ action: 'config.set', params: { mode: 'chmod 777' } }, { do: 'x', ask: 'x' })).toBe('touches a permission');
  });

  test('parseEnvelope rejects ops-action with write/from/missing step and redacts/blocks secrets in step', () => {
    expect(parseEnvelope(baseStepEnvelope()).ok).toBe(true);
    expect(parseEnvelope(baseStepEnvelope({ write: ['src/a.ts'] })).ok).toBe(false);
    expect(parseEnvelope(baseStepEnvelope({ step: undefined })).ok).toBe(false);
    expect(parseEnvelope(baseStepEnvelope({ step: { door: 'verb-execute', action: 'config.set', undo: 'ghp_0123456789abcdefghijklmnopqrstuvwxyzAB' } })).ok).toBe(false);
    expect(toBody(baseStepEnvelope(), 'subagent').text).toContain('allowed door with the declared undo');
  });

  test('captainHere stops failed kind, runs undo, and keeps other kinds running', async () => {
    const root = makeTemp('ops-step-cap-');
    const repo = join(root, 'repo');
    const dir = join(root, 'chunk');
    mkdirSync(repo, { recursive: true });
    mkdirSync(dir, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@invalid', ...args], { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q');
    writeFileSync(join(repo, 'a.txt'), 'a\n');
    git('add', '.');
    git('commit', '-qm', 'base');
    const base = git('rev-parse', 'HEAD');

    const failStep = baseStepEnvelope({
      do: 'Fail step',
      kind: 'kind-a',
      step: { door: 'verb-execute', action: 'pool.restart', params: { pool: 'p1' }, undo: 'pool.restore p1', undoTried: true },
    });
    const skippedStep = baseStepEnvelope({
      do: 'Second step of kind-a',
      kind: 'kind-a',
      step: { door: 'verb-execute', action: 'pool.restart', params: { pool: 'p2' }, undo: 'pool.restore p2', undoTried: true },
    });
    const okStep = baseStepEnvelope({
      do: 'Step of kind-b',
      kind: 'kind-b',
      step: { door: 'verb-execute', action: 'config.set', params: { key: 'k' }, undo: 'config.restore k', undoTried: true },
    });

    writeFileSync(join(dir, 'chunk.json'), JSON.stringify({ batch: 'b1', captain: 'c1', base, places: 2, tries: 2, envelopes: [failStep, skippedStep, okStep] }));
    writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch: 'b1', captain: 'c1', until: 1900000000000 }));

    const calls: string[] = [];
    const undos: string[] = [];
    const end = await captainHere(dir, repo, {
      now: () => 1800000000000,
      see: async () => new Map(),
      batch: async () => [],
      executeStep: async (step) => {
        calls.push(`${step.action}:${JSON.stringify(step.params)}`);
        if (step.action === 'pool.restart') return { ok: false, error: 'boom-cause' };
        return { ok: true, result: { ok: true } };
      },
      undoStep: async (step) => {
        undos.push(step.action);
        return { ok: true };
      },
    });

    expect(end.done).toBe(1);
    expect(calls).toEqual(['pool.restart:{"pool":"p1"}', 'config.set:{"key":"k"}']);
    expect(undos).toEqual(['pool.restart']);
    const rows = readFileSync(join(dir, 'receipts.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>);
    const skippedRow = rows.filter(r => r.envelope === envelopeId(skippedStep) && r.settled !== 'unread').at(-1);
    expect(skippedRow?.settled).toBe('stuck');
    expect(String(skippedRow?.why)).toContain("stopped kind 'kind-a'");
    expect(String(skippedRow?.why)).toContain('boom-cause');
  });

  test('rehearseOperatingStep produces a sealed record only on undo success and lets captainHere execute without custom undoStep', async () => {
    const root = makeTemp('ops-step-rehearse-');
    const repo = join(root, 'repo');
    const dir = join(root, 'chunk');
    mkdirSync(repo, { recursive: true });
    mkdirSync(dir, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@invalid', ...args], { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q');
    writeFileSync(join(repo, 'a.txt'), 'a\n');
    git('add', '.');
    git('commit', '-qm', 'base');
    const base = git('rev-parse', 'HEAD');

    const step = baseStepEnvelope({
      do: 'Rehearsed step',
      kind: 'kind-rehearse',
      step: {
        door: 'verb-execute',
        action: 'config.set',
        params: { key: 'k', value: 'v' },
        undo: { door: 'verb-execute', action: 'config.restore', params: { key: 'k' } },
        undoTried: true,
      },
    });
    const failedRehearsal = await rehearseOperatingStep(dir, step, {
      scene: 'ops-step.test',
      now: () => 1800000000000,
      executeStep: async () => ({ ok: false, error: 'rehearsal failed' }),
    });
    expect(failedRehearsal).toEqual({ ok: false, reason: 'rehearsal failed' });
    expect(refuseStepBeforeStart(step, undefined, dir, true)).toContain('no sealed sim record');

    const calls: string[] = [];
    const okRehearsal = await rehearseOperatingStep(dir, step, {
      scene: 'ops-step.test',
      now: () => 1800000000000,
      executeStep: async (s) => {
        calls.push(s.action);
        return { ok: true, result: { applied: true } };
      },
    });
    expect(okRehearsal).toEqual({ ok: true });
    expect(calls).toEqual(['config.restore']);
    expect(refuseStepBeforeStart(step, undefined, dir, true)).toBeNull();

    writeFileSync(join(dir, 'chunk.json'), JSON.stringify({ batch: 'b-rehearse', captain: 'c1', base, places: 1, tries: 1, envelopes: [step] }));
    writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch: 'b-rehearse', captain: 'c1', until: 1900000000000 }));
    const end = await captainHere(dir, repo, {
      now: () => 1800000000000,
      see: async () => new Map(),
      batch: async () => [],
      executeStep: async (s) => {
        calls.push(s.action);
        return { ok: true, result: { applied: true } };
      },
    });
    expect(end.done).toBe(1);
    expect(calls).toEqual(['config.restore', 'config.set']);
  });

  test('a needs-human graph exit is not reported as a successful operating step', async () => {
    const root = makeTemp('captain-unknown-');
    const envelope = baseStepEnvelope({ step: { door: 'verb-execute', action: 'trigger.revive', params: { graphId: 'unknown' }, undo: 'retire', undoTried: true } });
    const execute = defaultStepDoorExecutor({ stateRoot: root, executors: { 'trigger.revive': async () => ({ ok: true, outcome: 'needs-human', result: { executed: 'unknown' } }) } });
    const result = await execute(envelope.step!, envelope);
    expect(result.ok).toBe(false);
    expect(result.result).toEqual({ executed: 'unknown' });
  });

  test('default captain rehearses and runs a retired trigger without a caller record', async () => {
    const root = makeTemp('captain-default-rehearsal-'); const repo = join(root, 'repo'); const dir = join(root, 'chunk'); mkdirSync(repo); mkdirSync(dir);
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@invalid', ...args], { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q'); writeFileSync(join(repo, 'a'), 'a'); git('add', 'a'); git('commit', '-qm', 'base'); const base = git('rev-parse', 'HEAD');
    const graphId = 'synthetic-retired-trigger'; const db = openTriggerRegistry(dir);
    try {
      db.run(`INSERT INTO graph_trigger_registry (graph_id, decl_json, decl_sha, stage, registered_at, updated_at) VALUES (?, ?, 'synthetic', 'retired', '2026-01-01', '2026-01-01')`, [graphId, JSON.stringify({ graphId, file: 'synthetic.yaml' })]);
      const step = baseStepEnvelope({ step: { door: 'verb-execute', action: 'trigger.revive', params: { graphId }, undo: 'Retire trigger', undoTried: true } });
      writeFileSync(join(dir, 'chunk.json'), JSON.stringify({ batch: 'b', captain: 'c', base, places: 1, tries: 1, envelopes: [step] }));
      writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch: 'b', captain: 'c', until: Date.now() + 120000 }));
      const end = await captainHere(dir, repo);
      expect(end.left).toEqual([]);
      expect(end.done).toBe(1);
      expect(hasOperatingUndoRecord(dir, { ...step.step!, undo: step.step!.undo! })).toBe(true);
      expect(db.query('SELECT stage FROM graph_trigger_registry WHERE graph_id = ?').get(graphId)).toEqual({ stage: 'live' });
      const records = readFileSync(join(dir, 'undo-records', 'records.jsonl'), 'utf8');
      const again = await captainHere(dir, repo);
      expect(again.done).toBe(1);
      expect(readFileSync(join(dir, 'undo-records', 'records.jsonl'), 'utf8')).toBe(records);
      const undone = await stepUndoExecutor(defaultStepDoorExecutor({ stateRoot: dir }))(step.step!, step, { ok: false });
      expect(undone.ok).toBe(true);
      expect(db.query('SELECT stage FROM graph_trigger_registry WHERE graph_id = ?').get(graphId)).toEqual({ stage: 'retired' });
    } finally { db.close(); }
  }, 120000);

  test('default captain rehearses and runs a live trigger retirement without a caller record', async () => {
    const root = makeTemp('captain-default-retirement-'); const repo = join(root, 'repo'); const dir = join(root, 'chunk'); mkdirSync(repo); mkdirSync(dir);
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@invalid', ...args], { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q'); writeFileSync(join(repo, 'a'), 'a'); git('add', 'a'); git('commit', '-qm', 'base'); const base = git('rev-parse', 'HEAD');
    const graphId = 'synthetic-live-trigger'; const db = openTriggerRegistry(dir);
    try {
      db.run(`INSERT INTO graph_trigger_registry (graph_id, decl_json, decl_sha, stage, registered_at, updated_at) VALUES (?, ?, 'synthetic', 'live', '2026-01-01', '2026-01-01')`, [graphId, JSON.stringify({ graphId, file: 'synthetic.yaml' })]);
      const step = baseStepEnvelope({ step: { door: 'verb-execute', action: 'trigger.retire', params: { graphId }, undo: 'Revive trigger', undoTried: true } });
      writeFileSync(join(dir, 'chunk.json'), JSON.stringify({ batch: 'b', captain: 'c', base, places: 1, tries: 1, envelopes: [step] }));
      writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch: 'b', captain: 'c', until: Date.now() + 120000 }));
      expect(hasOperatingUndoRecord(dir, { ...step.step!, undo: step.step!.undo! })).toBe(false);
      const end = await captainHere(dir, repo);
      expect(end.left).toEqual([]);
      expect(end.done).toBe(1);
      expect(hasOperatingUndoRecord(dir, { ...step.step!, undo: step.step!.undo! })).toBe(true);
      expect(db.query('SELECT stage FROM graph_trigger_registry WHERE graph_id = ?').get(graphId)).toEqual({ stage: 'retired' });
      const undone = await stepUndoExecutor(defaultStepDoorExecutor({ stateRoot: dir }))(step.step!, step, { ok: false });
      expect(undone.ok).toBe(true);
      expect(db.query('SELECT stage FROM graph_trigger_registry WHERE graph_id = ?').get(graphId)).toEqual({ stage: 'live' });
    } finally { db.close(); }
  }, 120000);

  test('captain uses an isolated rehearsal port before the live step and requires its sealed record', async () => {
    const root = makeTemp('captain-isolated-rehearsal-');
    const repo = join(root, 'repo'); mkdirSync(repo);
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@invalid', ...args], { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q'); writeFileSync(join(repo, 'a'), 'a'); git('add', 'a'); git('commit', '-qm', 'base');
    const base = git('rev-parse', 'HEAD');
    for (const success of [true, false]) {
      const dir = join(root, String(success)); mkdirSync(dir);
      const step = baseStepEnvelope({ step: { door: 'verb-execute', action: 'config.set', params: { key: 'x' }, undo: { action: 'config.restore', params: { key: 'x' } }, undoTried: true } });
      writeFileSync(join(dir, 'chunk.json'), JSON.stringify({ batch: 'b', captain: 'c', base, places: 1, tries: 1, envelopes: [step] }));
      writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch: 'b', captain: 'c', until: 1900000000000 }));
      const calls: string[] = [];
      const end = await captainHere(dir, repo, {
        now: () => 1800000000000, see: async () => new Map(), batch: async () => [],
        rehearsalExecuteStep: async s => { calls.push(`isolated:${s.action}`); return { ok: success }; },
        executeStep: async s => { calls.push(`live:${s.action}`); return { ok: true }; },
        undoStep: async () => ({ ok: true }),
      });
      expect(calls).toEqual(success ? ['isolated:config.restore', 'live:config.set'] : ['isolated:config.restore']);
      expect(end.done).toBe(success ? 1 : 0);
      expect(refuseStepBeforeStart(step, undefined, dir, true) === null).toBe(success);
    }
  });

  test('captainHere releases stoppedKind on the next run after a successful undo, but keeps it stopped when undo failed', async () => {
    const root = makeTemp('ops-step-release-');
    const repo = join(root, 'repo');
    const dir = join(root, 'chunk');
    const failDir = join(root, 'fail-chunk');
    mkdirSync(repo, { recursive: true });
    mkdirSync(dir, { recursive: true });
    mkdirSync(failDir, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@invalid', ...args], { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q');
    writeFileSync(join(repo, 'a.txt'), 'a\n');
    git('add', '.');
    git('commit', '-qm', 'base');
    const base = git('rev-parse', 'HEAD');

    const failStep = baseStepEnvelope({
      do: 'Transient fail',
      kind: 'kind-a',
      step: { door: 'verb-execute', action: 'pool.restart', params: { pool: 'p1' }, undo: 'pool.restore', undoTried: true },
    });
    const retryStep = baseStepEnvelope({
      do: 'Followup after undo',
      kind: 'kind-a',
      step: { door: 'verb-execute', action: 'pool.restart', params: { pool: 'p2' }, undo: 'pool.restore', undoTried: true },
    });

    writeFileSync(join(dir, 'chunk.json'), JSON.stringify({ batch: 'b-rel', captain: 'c1', base, places: 1, tries: 1, envelopes: [failStep] }));
    writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch: 'b-rel', captain: 'c1', until: 1900000000000 }));
    await captainHere(dir, repo, {
      now: () => 1800000000000,
      see: async () => new Map(),
      batch: async () => [],
      executeStep: async () => ({ ok: false, error: 'transient-error' }),
      undoStep: async () => ({ ok: true }),
    });

    writeFileSync(join(dir, 'chunk.json'), JSON.stringify({ batch: 'b-rel', captain: 'c1', base, places: 1, tries: 1, envelopes: [failStep, retryStep] }));
    const nextEnd = await captainHere(dir, repo, {
      now: () => 1800000001000,
      see: async () => new Map(),
      batch: async () => [],
      executeStep: async () => ({ ok: true, result: { ok: true } }),
      undoStep: async () => ({ ok: true }),
    });
    expect(nextEnd.done).toBe(1);

    writeFileSync(join(failDir, 'chunk.json'), JSON.stringify({ batch: 'b-fail', captain: 'c1', base, places: 1, tries: 1, envelopes: [failStep] }));
    writeFileSync(join(failDir, 'lease.json'), JSON.stringify({ batch: 'b-fail', captain: 'c1', until: 1900000000000 }));
    await captainHere(failDir, repo, {
      now: () => 1800000000000,
      see: async () => new Map(),
      batch: async () => [],
      executeStep: async () => ({ ok: false, error: 'hard-error' }),
      undoStep: async () => ({ ok: false, error: 'undo-broken' }),
    });

    writeFileSync(join(failDir, 'chunk.json'), JSON.stringify({ batch: 'b-fail', captain: 'c1', base, places: 1, tries: 1, envelopes: [failStep, retryStep] }));
    const blockedEnd = await captainHere(failDir, repo, {
      now: () => 1800000001000,
      see: async () => new Map(),
      batch: async () => [],
      executeStep: async () => ({ ok: true, result: { ok: true } }),
      undoStep: async () => ({ ok: true }),
    });
    expect(blockedEnd.done).toBe(0);
    const blockedRows = readFileSync(join(failDir, 'receipts.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>);
    const retryRow = blockedRows.filter(r => r.envelope === envelopeId(retryStep) && r.settled !== 'unread').at(-1);
    expect(retryRow?.settled).toBe('stuck');
    expect(String(retryRow?.why)).toContain('stopped after undo failure');
  });

  test('rehearseChunkOperatingSteps rehearses undoTried: true once, skips undoTried: false, and blocks failed rehearsal', async () => {
    const root = makeTemp('ops-step-chunk-rehearse-');
    const repo = join(root, 'repo');
    const dir = join(root, 'chunk');
    mkdirSync(repo, { recursive: true });
    mkdirSync(dir, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@invalid', ...args], { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q');
    writeFileSync(join(repo, 'a.txt'), 'a\n');
    git('add', '.');
    git('commit', '-qm', 'base');
    const base = git('rev-parse', 'HEAD');

    const okStep = baseStepEnvelope({
      do: 'Chunk ok step',
      kind: 'kind-chunk-ok',
      step: {
        door: 'verb-execute',
        action: 'config.set',
        params: { key: 'k1', value: 'v1' },
        undo: { door: 'verb-execute', action: 'config.restore', params: { key: 'k1' } },
        undoTried: true,
      },
    });
    const untriedStep = baseStepEnvelope({
      do: 'Chunk untried step',
      kind: 'kind-chunk-untried',
      step: {
        door: 'verb-execute',
        action: 'config.set',
        params: { key: 'k2', value: 'v2' },
        undo: { door: 'verb-execute', action: 'config.restore', params: { key: 'k2' } },
        undoTried: false,
      },
    });
    const failRehearsalStep = baseStepEnvelope({
      do: 'Chunk fail rehearsal step',
      kind: 'kind-chunk-fail',
      step: {
        door: 'verb-execute',
        action: 'pool.restart',
        params: { pool: 'p1' },
        undo: { door: 'verb-execute', action: 'pool.restore', params: { pool: 'p1' } },
        undoTried: true,
      },
    });

    const rehearsalCalls: string[] = [];
    const exec = async (s: NonNullable<WorkEnvelope['step']>) => {
      rehearsalCalls.push(`${s.action}:${JSON.stringify(s.params ?? {})}`);
      if (s.action === 'pool.restore') return { ok: false, error: 'restore-blocked' };
      return { ok: true, result: { ok: true } };
    };

    await rehearseChunkOperatingSteps(dir, [okStep, untriedStep, failRehearsalStep], {
      now: () => 1800000000000,
      executeStep: exec,
    });
    // Repeated call must not re-rehearse okStep that already has a sealed record.
    await rehearseChunkOperatingSteps(dir, [okStep, untriedStep], {
      now: () => 1800000001000,
      executeStep: exec,
    });

    expect(rehearsalCalls).toEqual([
      'config.restore:{"key":"k1"}',
      'pool.restore:{"pool":"p1"}',
    ]);
    expect(refuseStepBeforeStart(okStep, undefined, dir, true)).toBeNull();
    expect(refuseStepBeforeStart(untriedStep, undefined, dir, false)).toContain('not tried in the sim world');
    expect(refuseStepBeforeStart(failRehearsalStep, undefined, dir, true)).toContain('no sealed sim record');

    writeFileSync(join(dir, 'chunk.json'), JSON.stringify({ batch: 'b-chunk', captain: 'c1', base, places: 1, tries: 1, envelopes: [okStep, untriedStep, failRehearsalStep] }));
    writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch: 'b-chunk', captain: 'c1', until: 1900000000000 }));
    const end = await captainHere(dir, repo, {
      now: () => 1800000002000,
      see: async () => new Map(),
      batch: async () => [],
      executeStep: async () => ({ ok: true, result: { applied: true } }),
    });
    expect(end.done).toBe(1);
  });

  test('captain rehearses with its isolated port before admitting an operating step', async () => {
    const root = makeTemp('ops-step-captain-isolated-');
    const repo = join(root, 'repo');
    const dir = join(root, 'chunk');
    mkdirSync(repo); mkdirSync(dir);
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@invalid', ...args], { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q'); writeFileSync(join(repo, 'a'), 'a'); git('add', 'a'); git('commit', '-qm', 'base');
    const step = baseStepEnvelope({ step: { door: 'verb-execute', action: 'config.set', params: { key: 'k' }, undo: { action: 'config.restore', params: { key: 'k' } }, undoTried: true } });
    writeFileSync(join(dir, 'chunk.json'), JSON.stringify({ batch: 'b', captain: 'c', base: git('rev-parse', 'HEAD'), places: 1, tries: 1, envelopes: [step] }));
    writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch: 'b', captain: 'c', until: 1900000000000 }));
    const calls: string[] = [];
    const end = await captainHere(dir, repo, {
      now: () => 1800000000000, see: async () => new Map(), batch: async () => [],
      rehearsal: { executeStep: async s => { calls.push(`rehearsal:${s.action}`); return { ok: true }; } },
      executeStep: async s => { calls.push(`live:${s.action}`); return { ok: true }; },
    });
    expect(end.done).toBe(1);
    expect(calls).toEqual(['rehearsal:config.restore', 'live:config.set']);
    expect(refuseStepBeforeStart(step, undefined, dir, true)).toBeNull();
  });

  test('rehearsal without an isolated executor refuses rather than running a live undo', async () => {
    const dir = makeTemp('ops-step-no-sim-');
    const step = baseStepEnvelope({ step: { door: 'verb-execute', action: 'config.set', undo: { action: 'config.restore', params: { key: 'k' } }, undoTried: true } });
    const result = await rehearseOperatingStep(dir, step, { scene: 'test' });
    expect(result).toEqual({ ok: false, reason: 'an isolated rehearsal executor is required' });
    expect(refuseStepBeforeStart(step, undefined, dir, true)).toContain('no sealed sim record');
  });

  test('a later successful undo clears an earlier stopped-kind receipt on restart', async () => {
    const root = makeTemp('ops-step-replay-release-');
    const repo = join(root, 'repo');
    const dir = join(root, 'chunk');
    mkdirSync(repo, { recursive: true });
    mkdirSync(dir, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@invalid', ...args], { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q');
    writeFileSync(join(repo, 'a.txt'), 'a\n');
    git('add', '.');
    git('commit', '-qm', 'base');
    const step = baseStepEnvelope({ kind: 'kind-release' });
    writeFileSync(join(dir, 'chunk.json'), JSON.stringify({ batch: 'b-release', captain: 'c1', base: git('rev-parse', 'HEAD'), places: 1, tries: 1, envelopes: [step] }));
    writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch: 'b-release', captain: 'c1', until: 1900000000000 }));
    writeFileSync(join(dir, 'receipts.jsonl'), [
      JSON.stringify({ envelope: 'old', settled: 'stuck', stoppedKind: 'kind-release', why: 'temporary' }),
      JSON.stringify({ envelope: 'other', settled: 'stuck', stoppedKind: 'kind-release', undone: true, why: 'restored' }),
    ].join('\n') + '\n');
    let calls = 0;
    const end = await captainHere(dir, repo, {
      now: () => 1800000000000,
      see: async () => new Map(),
      batch: async () => [],
      executeStep: async () => { calls++; return { ok: true }; },
      undoStep: async () => ({ ok: true }),
    });
    expect(calls).toBe(1);
    expect(end.done).toBe(1);
  });

  test('captainHere does not rehearse or mutate an expired lease', async () => {
    const root = makeTemp('ops-step-expired-rehearse-');
    const dir = join(root, 'chunk');
    mkdirSync(dir, { recursive: true });
    const step = baseStepEnvelope({ kind: 'kind-expired-rehearse' });
    const state = join(root, 'device.json');
    writeFileSync(state, 'before');
    writeFileSync(join(dir, 'chunk.json'), JSON.stringify({ batch: 'b-expired', captain: 'c1', base: '0'.repeat(40), places: 1, tries: 1, envelopes: [step] }));
    writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch: 'b-expired', captain: 'c1', until: 1800000000000 }));
    let calls = 0;
    const end = await captainHere(dir, root, {
      now: () => 1800000000001,
      see: async () => new Map(),
      batch: async () => [],
      executeStep: async () => { calls++; writeFileSync(state, 'changed'); return { ok: true }; },
    });
    expect(end.stopped).toBe('lease-lost');
    expect(calls).toBe(0);
    expect(readFileSync(state, 'utf8')).toBe('before');
  });
});
