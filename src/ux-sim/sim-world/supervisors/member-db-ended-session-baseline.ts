// FU-MAIN-1B3DCD2DD1F464971C02-REST-REMAINING-1: capture the named rules test, not a PostgreSQL run.
import { spawn } from 'node:child_process';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MEMBER-DB-ENDED-SESSION-BASELINE',
  title: 'The named test records its outcome without claiming PostgreSQL coverage',
  async run(ctx) {
    const child = spawn(process.execPath, ['test', 'test/rules-contract.test.ts'], { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    const status = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    const raw = stdout + '\n' + stderr;
    const pass = raw.match(/^\s*(\d+) pass\s*$/m);
    const fail = raw.match(/^\s*(\d+) fail\s*$/m);
    const skip = raw.match(/^\s*(\d+) skip\s*$/m);
    const ran = raw.match(/^Ran (\d+) tests? across 1 file\./m);
    const failingNames = [...raw.matchAll(/^\(fail\) (.+?)(?: \[.*\])?\s*$/gm)].map(match => match[1]);
    const outcome = {
      test: 'test/rules-contract.test.ts',
      rawCounts: [pass?.[0].trim() ?? null, fail?.[0].trim() ?? null],
      skipped: skip ? Number(skip[1]) : ran ? 0 : null,
      failingNames,
      postgresql: 'not measured',
      exitStatus: status,
    };
    ctx.recorder.event('named-test-outcome', outcome);
    const ok = status === 0 && pass?.[1] === '181' && fail?.[1] === '0' && ran?.[1] === '181' && outcome.skipped === 0 && failingNames.length === 0;
    return ok ? { ok: true } : { ok: false, reason: 'named test baseline differs', diff: `${JSON.stringify(outcome)}\n${raw}` };
  },
}];
