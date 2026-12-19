// A fresh runner process. Only the measurement is synthetic, and records ownership before doing work.
import { liveDeskStore, runJobOnce } from '../../../kit/gate-desk/live.js';

const [root, key, attempt] = process.argv.slice(2) as [string, string, string];
const store = liveDeskStore(root);
runJobOnce(root, key, Date.now, {
  expectedAttempt: Number(attempt),
  execPregateLight(job) {
    store.event({ ev: 'measured', launched: Number(attempt), attempt: job.attempt, ownsPid: store.read(key)?.runner?.pid === process.pid });
    return { rc: 0 };
  },
});
