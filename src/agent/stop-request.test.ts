// ONE-STOP-DOOR (WORKER-UNIFY §2-7) — id space · request shape · ledger row · the STOP-* scenes.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { prodInstanceRoot } from '../instance/resolve.js';
import { simWorldScenarios } from '../ux-sim/sim-world/worker/one-stop-door.js';
import { readStopDeadline } from '../ux-sim/sim-world/worker/stop-door-timeout.js';
import { dispatchAgentStop } from './agent-stop-tool.js';
import { AgentRegistry } from './registry.js';
import { createNextTuiBackgroundBridge } from '../repl/index.js';
import { dispatchShellKill } from '../skills/tools/shell-runner.js';
import { stopDetachedShellCapsuleOutcome } from '../turn-capsule/shell-capsule.js';
import { parseStopTarget, recordStop, requestStop, stopLedgerPath, stopTargetId } from './stop-request.js';

describe('id space', () => {
  test('prefixed ids keep their kind; bare ids are read by native shape; junk prefixes stay ids', () => {
    expect(parseStopTarget('task:abc')).toEqual({ kind: 'task', id: 'abc', target: 'task:abc' });
    expect(parseStopTarget('capsule:shell-k2-3')?.kind).toBe('capsule');
    expect(parseStopTarget('shell-k2-3')).toEqual({ kind: 'capsule', id: 'shell-k2-3', target: 'capsule:shell-k2-3' });
    expect(parseStopTarget('sh-ab12')?.kind).toBe('shell');
    expect(parseStopTarget('task_9')).toEqual({ kind: 'agent', id: 'task_9', target: 'agent:task_9' });
    expect(parseStopTarget('pod:job-1')).toEqual({ kind: 'agent', id: 'pod:job-1', target: 'agent:pod:job-1' });
    expect(parseStopTarget('agent:')).toBeNull();
    expect(parseStopTarget('  ')).toBeNull();
    expect(stopTargetId('shell', 'sh-1')).toBe('shell:sh-1');
  });
});

describe('ledger', () => {
  test('one JSONL row per request · reason flattened · default path under the instance data dir', () => {
    const dir = mkdtempSync(join(tmpdir(), 'stop-ledger-'));
    try {
      const path = join(dir, 'x', 'stop-ledger.jsonl');
      recordStop({ who: 'tui:s', reason: 'a\nb', target: parseStopTarget('task:t1')! },
        { stopped: false, alreadyEnded: false, refused: 'not-owner' }, { path, now: () => new Date(0) });
      expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ at: '1970-01-01T00:00:00.000Z', who: 'tui:s', target: 'task:t1', kind: 'task',
        reason: 'a b', stopped: false, alreadyEnded: false, refused: 'not-owner' });
      expect(stopLedgerPath('/r')).toBe('/r/data/stop-ledger.jsonl');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test('a door called directly records its own row; through requestStop it does not double-record', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'stop-ledger-'));
    try {
      // bunfig preload (test/preload-isolation.ts) stamps ELANOUS_STATE_DIR to a tmp universe: the default ledger is never
      // the operating one.
      expect(stopLedgerPath()).not.toBe(stopLedgerPath(prodInstanceRoot()));
      expect(stopLedgerPath()).toBe(join(process.env.ELANOUS_STATE_DIR!, 'data', 'stop-ledger.jsonl'));
      const registry = new AgentRegistry();
      // Direct door call (AgentStop tool): one row in the instance ledger.
      await dispatchAgentStop({ taskId: 'ghost-direct', reason: 'r' }, { registry, requester: 's', who: 'agent-tool:s' });
      const rows = readFileSync(stopLedgerPath(), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((r) => r.target === 'agent:ghost-direct');
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ who: 'agent-tool:s', refused: 'not-found' });
      // Via requestStop with ledger:false doors: exactly one row in the given ledger.
      const path = join(dir, 'l.jsonl');
      await requestStop({ who: 'els:p', target: 'agent:ghost-req', reason: 'r', requester: 's' },
        { agent: async (id, req) => (await dispatchAgentStop({ taskId: id }, { registry, requester: req.requester!, ledger: false })).stop! },
        { ledgerPath: path });
      expect(readFileSync(path, 'utf8').trim().split('\n')).toHaveLength(1);
      expect(readFileSync(stopLedgerPath(), 'utf8')).not.toContain('ghost-req');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('the real TUI task-stop IPC', () => {
  test('a task-stop message into the Next TUI background bridge leaves one tui:<session> row with the verdict', () => {
    const prev = process.env.ELANOUS_NEXT_TUI_BG_STATUS;
    process.env.ELANOUS_NEXT_TUI_BG_STATUS = '1';
    const sessionId = `ipc-${Date.now().toString(36)}`;
    const bridge = createNextTuiBackgroundBridge(sessionId, () => 0);
    try {
      expect(bridge).not.toBeNull();
      process.emit('message' as never, { type: 'elanous.next-tui.task-stop', sessionId, taskId: 'ghost-ipc', reason: 'Esc on row' } as never);
      process.emit('message' as never, { type: 'elanous.next-tui.task-stop', sessionId: 'another', taskId: 'ghost-other' } as never);
      const rows = readFileSync(stopLedgerPath(), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)
        .filter((r) => r.who === `tui:${sessionId}` || r.target === 'task:ghost-other');
      expect(rows).toEqual([expect.objectContaining({ who: `tui:${sessionId}`, target: 'task:ghost-ipc', kind: 'task', reason: 'Esc on row',
        stopped: false, refused: 'not-found' })]);
    } finally {
      bridge?.dispose();
      if (prev === undefined) delete process.env.ELANOUS_NEXT_TUI_BG_STATUS; else process.env.ELANOUS_NEXT_TUI_BG_STATUS = prev;
    }
  });
  test('an empty target is recorded with the missing-id answer', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'stop-ledger-'));
    try {
      const r = await requestStop({ who: 'telegram:c', target: 'agent:', reason: 'x' }, {}, { ledgerPath: join(dir, 'l.jsonl') });
      expect(r.outcome.refused).toBe('missing-id');
      expect(JSON.parse(readFileSync(join(dir, 'l.jsonl'), 'utf8'))).toMatchObject({ who: 'telegram:c', target: 'agent:', refused: 'missing-id' });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('STOP-* sim scenes', () => {
  const IDS = ['STOP-FROM-TUI', 'STOP-FROM-ELS', 'STOP-FROM-TELEGRAM', 'STOP-ALREADY-FINISHED'];
  test('registered in the worker pack · expected green', () => {
    const worlds = join(import.meta.dir, '../ux-sim/worlds');
    const pack = parseYaml(readFileSync(join(worlds, 'sim-world-worker.yaml'), 'utf8')) as { scenarios: { id: string; module: string }[] };
    expect(pack.scenarios.filter((s) => s.module.endsWith('/one-stop-door.ts')).map((s) => s.id)).toEqual(IDS);
    const table = JSON.parse(readFileSync(join(worlds, 'expect', 'worker', 'one-stop-door.json'), 'utf8')) as { entries: Record<string, { expect: string }> };
    expect(IDS.map((id) => table.entries[`worker/${id}`]?.expect)).toEqual(IDS.map(() => 'green'));
    expect(simWorldScenarios.map((s) => s.id)).toEqual(IDS);
  });
  for (const seed of [1, 2]) for (const engine of ['legacy', 'graph'] as const) {
    test(`seed ${seed} · ${engine}: all green`, async () => {
      const root = mkdtempSync(join(tmpdir(), 'stop-sim-'));
      try {
        const out: Record<string, unknown> = {};
        for (const scene of simWorldScenarios) {
          out[scene.id] = await scene.run({ world: 'worker', scenarioId: scene.id, seed, engine, universeRoot: root, random: () => 0.5,
            recorder: { event: () => {} }, device: () => { throw new Error('no device'); } } as never);
        }
        expect(out).toEqual(Object.fromEntries(IDS.map((id) => [id, { ok: true }])));
      } finally { rmSync(root, { recursive: true, force: true }); }
    });
  }
});

describe('missing id at the doors', () => {
  test('ShellKill and the capsule door answer missing-id with a row instead of throwing', async () => {
    const s = await dispatchShellKill({}, { get: () => undefined } as never, 'sess-m', { who: 'shell-tool:sess-m' });
    const c = stopDetachedShellCapsuleOutcome('', 'sess-m', { who: 'capsule-door:sess-m' });
    expect(s.stop?.refused).toBe('missing-id');
    expect(c.refused).toBe('missing-id');
    const rows = readFileSync(stopLedgerPath(), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)
      .filter((r) => r.who === 'shell-tool:sess-m' || r.who === 'capsule-door:sess-m');
    expect(rows.map((r) => [r.kind, r.target, r.refused])).toEqual([['shell', '(empty)', 'missing-id'], ['capsule', '(empty)', 'missing-id']]);
  });
});

test('an unacknowledged remote stop returns timeout at the policy deadline', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'stop-timeout-'));
  try {
    const result = await readStopDeadline(dir);
    expect(result.before.outcome).toMatchObject({ stopped: false, refused: 'not-owner', reason: 'pending' });
    expect(result.at.outcome).toMatchObject({ stopped: false, alreadyEnded: false, refused: 'timeout' });
    expect(result.rows.map(({ target, stopped, refused }) => [target, stopped, refused])).toEqual([
      ['worker:remote', false, 'not-owner'],
      ['worker:remote', false, 'timeout'],
      ['worker:remote', false, 'not-owner'],
      ['worker:missing', false, 'not-found'],
    ]);
    expect(result.mismatch.outcome.refused).toBe('not-owner');
    expect(result.missing.outcome.refused).toBe('not-found');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
