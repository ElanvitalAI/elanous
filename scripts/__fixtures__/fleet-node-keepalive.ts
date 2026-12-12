import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

export const keepalivePolicy = parse(readFileSync(new URL(
  '../../graphs/policies/orphan-node-keepalive-leak.yaml', import.meta.url,
), 'utf8')) as { keepalive_ms: number; probe_budget_ms: number; probe_interval_ms: number };

// Each fixture watches the test runner. Watching the immediate wrapper instead
// would let a leader-only fleet stop pass the process-group regression.
const watchRunner = `
  const runner = Number(process.argv[1]);
  const checkRunner = () => {
    try { process.kill(runner, 0); }
    catch (error) { if (error.code === 'ESRCH') process.exit(0); else throw error; }
  };
  checkRunner();
  setInterval(checkRunner, ${keepalivePolicy.probe_interval_ms});
`;

// The caller passes its PID as argv[1], before the fixture-specific arguments.
export const fleetKeepalivePrelude = `
  const fs = require('node:fs');
  const { spawn } = require('node:child_process');
  ${watchRunner}
  const c = spawn(process.execPath, ['-e', ${JSON.stringify(watchRunner)}, String(runner)], { stdio: 'ignore' });
`;
