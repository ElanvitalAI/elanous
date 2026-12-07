import { expect, test } from 'bun:test';
import { openClaudeStreamWorkerSession, type WorkerSessionEvent } from '../agent-mission/cli-worker-session.js';
import { createFakeClaudeStream } from '../ux-sim/sim-world/worker/cli-worker-devices.js';

test('CLI-WORKER-ADAPTER-1: an immediate Claude result is the last worker event', async () => {
  const fake = createFakeClaudeStream('synthetic-payload');
  const session = openClaudeStreamWorkerSession(fake);
  const events: WorkerSessionEvent[] = [];
  let approvalReady!: () => void;
  const approval = new Promise<void>(resolve => { approvalReady = resolve; });
  session.onEvent(event => {
    events.push(event);
    if (event.kind === 'state' && event.state === 'needs-approval') approvalReady();
  });
  try {
    await session.send('synthetic work');
    await approval;
    await session.answer(true);
    expect(events).toEqual([
      { kind: 'state', state: 'working' },
      { kind: 'state', state: 'needs-approval' },
      { kind: 'state', state: 'done' },
      { kind: 'result', ok: true },
    ]);
  } finally {
    await session.close();
    fake.stdout.end();
  }
});
