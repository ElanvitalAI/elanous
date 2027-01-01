import { beforeAll, expect, test } from 'bun:test';
import { testRunShellIssuer } from '../shell-primitive/runshell-test-issuer.js';
import { RUNSHELL_APPROVAL_CALL, RUNSHELL_APPROVAL_RESULT, type RunShellApprovalCall } from '../tui-client/next-runshell-approval.js';
import { globalTaskNotificationQueue } from '../agent/task-notification.js';
import { CAPSULE_FRAME_PREFIX, parseCapsuleFrame } from '../turn-capsule/capsule-frame.js';
import { watchShellLineFrames } from '../turn-capsule/shell-watch-frame.js';
let buildReplTools: typeof import('./index.js').buildReplTools;
beforeAll(async () => { void testRunShellIssuer; ({ buildReplTools } = await import('./index.js')); });

test('Next TUI offers RunShell with its background line-watch inputs', () => {
  const tools = buildReplTools();
  const spec = tools.specs.find(tool => tool.name === 'RunShell');
  expect(spec).toBeDefined();
  expect(spec?.parameters.properties).toHaveProperty('watchPattern');
  expect(spec?.parameters.properties).toHaveProperty('watchMinLines');
});

test('RunShell cannot bypass approval or silently ignore a requested sandbox', async () => {
  const oldSeat = process.env.ELANOUS_TRACK;
  const oldSend = process.send;
  const connected = Object.getOwnPropertyDescriptor(process, 'connected');
  process.env.ELANOUS_TRACK = 'watch-test';
  Object.defineProperty(process, 'connected', { configurable: true, value: true });
  let requests = 0;
  (process as any).send = (message: RunShellApprovalCall) => {
    if (message.type === RUNSHELL_APPROVAL_CALL) {
      requests++;
      queueMicrotask(() => process.emit('message', { type: RUNSHELL_APPROVAL_RESULT, callId: message.callId, approval: null }));
    }
    return true;
  };
  try {
    const tools = buildReplTools({ nextTui: true, sessionId: 'watch-approval' });
    const denied = await tools.dispatch('RunShell', { command: ['echo', 'test'], mode: 'bg', approval: 'always' }) as { outcome: string; stdout: string };
    expect(denied.outcome).toBe('denied');
    expect(denied.stdout).toBe('');
    expect(requests).toBe(1);
    delete process.env.ELANOUS_TRACK;
    const unavailable = await tools.dispatch('RunShell', {
      command: ['/bin/sh', '-c', 'printf should-not-run || ngrok version'], mode: 'bg', approval: 'none',
    }) as { outcome: string; stdout: string; exitCode: number | null };
    expect(unavailable.outcome).toBe('denied');
    expect(unavailable.stdout).toBe('');
    expect(unavailable.exitCode).toBeNull();
    const sandboxed = await tools.dispatch('RunShell', { command: ['echo', 'test'], mode: 'inline', sandbox: 'strict' }) as { outcome: string; sandboxed: boolean; sandboxTool: string; stdout: string; exitCode: number | null };
    if (sandboxed.outcome === 'denied') {
      expect(sandboxed.sandboxed).toBe(false);
      expect(sandboxed.exitCode).toBeNull();
      expect(sandboxed.stdout).toBe('');
    } else {
      expect(sandboxed.sandboxed).toBe(true);
      expect(['bwrap', 'sandbox-exec']).toContain(sandboxed.sandboxTool);
    }
  } finally {
    (process as any).send = oldSend;
    if (connected) Object.defineProperty(process, 'connected', connected); else delete (process as any).connected;
    if (oldSeat === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = oldSeat;
  }
});

test('a real background RunShell match becomes one session-scoped progress frame', async () => {
  const frames: string[] = [];
  const stop = watchShellLineFrames('o1-test', globalTaskNotificationQueue, frame => frames.push(frame));
  try {
    const tools = buildReplTools({ nextTui: true, sessionId: 'o1-test' });
    const result = await tools.dispatch('RunShell', {
      command: ['sh', '-c', 'sleep 0.2; echo O1_IGNORE; sleep 0.2; echo O1_MATCH; sleep 0.2'],
      mode: 'bg', watchPattern: '^O1_MATCH$', approval: 'none',
    }) as { outcome?: string };
    expect(result.outcome).toBe('started');
    const deadline = Date.now() + 5000;
    while (frames.length === 0 && Date.now() < deadline) await Bun.sleep(20);
    expect(frames).toHaveLength(1);
    const event = parseCapsuleFrame(frames[0]!.slice(CAPSULE_FRAME_PREFIX.length), 'o1-test');
    expect(event).toMatchObject({ type: 'capsule-progress', kind: 'shell', sessionId: 'o1-test' });
    expect(event?.type === 'capsule-progress' && event.line).toContain('O1_MATCH');
    expect(event?.type === 'capsule-progress' && event.line).not.toContain('O1_IGNORE');
    await Bun.sleep(300);
    expect(frames).toHaveLength(1);
  } finally { stop(); }
}, 10_000);
