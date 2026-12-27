import { afterEach, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { plainWork } from '../../ux-sim/sim-world/fleet/grid-work-envelope.js';
import { captainHere } from './captain-live.js';
import { envelopeId, parseEnvelope, toBody, type WorkEnvelope } from './envelope.js';
import { forbiddenStepCategory, hasStepUndo, refuseStepBeforeStart } from './ops-step.js';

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
});
