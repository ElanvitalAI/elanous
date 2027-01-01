// The real desk supervisor launches this collector; only the remote transport and clock are simulated.
import { writeFileSync } from 'node:fs';
import { runJobOnce } from '../../../kit/gate-desk/live.js';

const [root, key, now, outcome] = process.argv.slice(2);
const result = runJobOnce(root!, key!, () => Number(now), {
  expectedAttempt: 1,
  pregateBoundary: {
    seatState: root!,
    runner: {
      local: () => ({ rc: 0, stdout: 'a'.repeat(40), stderr: '' }),
      ssh: () => outcome === 'running'
        ? { rc: 0, stdout: 'running\n', stderr: '' }
        : { rc: 255, stdout: '', stderr: 'unreachable' },
    },
  },
});
writeFileSync(`${root}/collector-${outcome}.json`, JSON.stringify({ pid: process.pid, pgid: process.env.ELANOUS_DESK_PGID, result }));
