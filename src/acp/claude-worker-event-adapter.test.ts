import { expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeStreamLineToWorker } from '../agent-mission/cli-worker-session.js';
import { startElsServer } from '../els/server.js';
import type { WorkerCompletionEvent } from '../els/worker-registry.js';
import type { MessageEnvelope } from '../worker/contract.js';
import { createFakeClaudeStream } from '../ux-sim/sim-world/worker/cli-worker-devices.js';

const SENTINEL = 'synthetic-credential-271828';

// Fake `claude -p --input-format stream-json --output-format stream-json` frames, literal.
const FIXTURES = {
  init: { type: 'system', subtype: 'init', session_id: SENTINEL },
  approval: { type: 'control_request', request_id: 'approval-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: SENTINEL } } },
  screenText: { type: 'assistant', message: { content: [{ type: 'text', text: '[? needs-approval] done' }] } },
  success: { type: 'result', subtype: 'success', is_error: false, result: SENTINEL },
  errorResult: { type: 'result', subtype: 'success', is_error: true },
  maxTurns: { type: 'result', subtype: 'error_max_turns' },
} as const;

test('CLI-WORKER-ADAPTER-3: claude stream-json frames map approval and completion without copying payloads', () => {
  expect(claudeStreamLineToWorker(FIXTURES.init)).toEqual({ events: [{ kind: 'state', state: 'working' }] });
  expect(claudeStreamLineToWorker(FIXTURES.approval)).toEqual({
    events: [{ kind: 'state', state: 'needs-approval' }],
    approval: { requestId: 'approval-1', input: { command: SENTINEL } },
  });
  // Text that looks like a badge is not a state: judgment comes from protocol frames, never from screen text.
  expect(claudeStreamLineToWorker(FIXTURES.screenText)).toEqual({ events: [] });
  expect(claudeStreamLineToWorker(FIXTURES.success)).toEqual({ events: [{ kind: 'state', state: 'done' }, { kind: 'result', ok: true }] });
  expect(claudeStreamLineToWorker(FIXTURES.errorResult)).toEqual({ events: [{ kind: 'state', state: 'failed' }, { kind: 'result', ok: false }] });
  expect(claudeStreamLineToWorker(FIXTURES.maxTurns)).toEqual({ events: [{ kind: 'state', state: 'failed' }, { kind: 'result', ok: false }] });
  const exported = JSON.stringify([FIXTURES.init, FIXTURES.success].map(frame => claudeStreamLineToWorker(frame)));
  expect(exported.split(SENTINEL).length - 1, 'credential value printed 0').toBe(0);
});

function stateFiles(root: string): string {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => { try { return readFileSync(join(entry.parentPath, entry.name), 'utf8'); } catch { return ''; } })
    .join('\n');
}

test('CLI-WORKER-ADAPTER-3: claude on the default ELS server — approval, same-envelope send and steer, completion, credential value printed 0', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'els-claude-worker-'));
  const started = await startElsServer({ stateRoot: cwd, stall: false, mailWake: false, shellWorkerSession: false });
  if (!('server' in started)) throw new Error(started.message);
  try {
    const claude = createFakeClaudeStream(SENTINEL);
    const completions: WorkerCompletionEvent[] = [];
    started.workerRegistry.onCompletion(event => completions.push(event));
    const tab = await started.openCliWorker({ engine: 'claude', io: claude, owner: 'operator', ws: 'test', cwd, title: 'claude' });
    const envelope: MessageEnvelope = { id: 'work', from: 'operator', to: tab.pane, kind: 'request', priority: 'normal', body: 'work' };
    expect(await tab.deliver('send', envelope)).toEqual({ ok: true, op: 'send', envelopeId: 'work', pane: tab.pane });
    for (let i = 0; i < 2000 && started.workerRegistry.badgeFor?.(tab.pane)?.label !== '[? needs-approval]'; i++) await new Promise(resolve => setImmediate(resolve));
    expect(started.workerRegistry.badgeFor?.(tab.pane)?.label).toBe('[? needs-approval]');
    expect(await tab.deliver('steer', envelope)).toEqual({ ok: true, op: 'steer', envelopeId: 'work', pane: tab.pane });
    await tab.answer(true);
    for (let i = 0; i < 2000 && completions.length === 0; i++) await new Promise(resolve => setImmediate(resolve));
    expect(claude.device.sends).toEqual(['work']);
    expect(claude.device.steers).toEqual(['work']);
    expect(claude.device.approvals).toEqual(['allow']);
    expect(completions).toMatchObject([{ workerId: tab.pane, kind: 'cli', outcome: 'done', reason: null }]);
    expect(started.workerRegistry.list().filter(row => row.id === tab.pane)).toMatchObject([{ kind: 'cli', state: 'done' }]);
    const visible = JSON.stringify([completions, started.workerRegistry.list(), started.workerRegistry.watchEvents?.(0), started.core.list()]) + stateFiles(cwd);
    expect(visible.split(SENTINEL).length - 1, 'credential value printed 0').toBe(0);
  } finally {
    await started.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});
