// Executed only as a disposable child process by seat-self-exit.test.ts.
import { writeSync } from 'node:fs';
import { createSeatControl } from '../../seat/seat-control.js';
import { createSeatStopDriver, requestSeatStop, setSeatStopHandler } from '../../tui/seat-stop-port.js';
import { selfExit } from './seat-self-exit.js';

let busy = true;
const emit = (text: string) => writeSync(1, `${text}\n`);
const control = createSeatControl({
  checkpoint: async mode => { emit(`checkpoint:${mode}`); },
  exit: () => { emit('exit'); process.exit(0); },
  migrate: () => { throw new Error('unexpected migrate'); },
  abort: () => { throw new Error('unexpected abort'); },
});
const driver = createSeatStopDriver({ control, busy: () => busy });
setSeatStopHandler(request => driver.request(request));
const result = await selfExit({ seat: 'TEST', readHandoff: async () => '## 마감\n- 인계 완료\n', confirm: async () => true,
  stop: () => requestSeatStop({ requestId: 'isolated-child', mode: 'quit' }) });
if (!result.ok || result.status !== 'waiting') throw new Error('quit was not deferred');
await driver.turnEnded(); // still busy: cannot checkpoint or exit
emit('waiting');
busy = false;
await driver.turnEnded(); // real control executes checkpoint and exits this child
throw new Error('quit did not exit');
