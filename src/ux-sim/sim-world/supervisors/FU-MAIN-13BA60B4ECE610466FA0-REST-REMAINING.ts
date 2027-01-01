import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readFailureStreak } from '../../../steward/failure-streak.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-13BA60B4ECE610466FA0-REST-REMAINING';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'A stale lock and two triage processes keep one answer without a false killed stage',
  async run({ universeRoot, recorder }) {
    const root = join(universeRoot, 'steward-race');
    const dir = join(root, 'steward');
    mkdirSync(join(dir, 'stage.lock'), { recursive: true });
    writeFileSync(join(dir, 'stage.lock', 'pid'), '99999999');
    writeFileSync(join(dir, 'issues.json'), JSON.stringify([{ identifier: 'ELA-1', ref: 'one', title: 'One issue', body: '' }]));
    const script = join(root, 'child.ts');
    const triage = new URL('../../../steward/triage.ts', import.meta.url).href;
    const streak = new URL('../../../steward/failure-streak.ts', import.meta.url).href;
    writeFileSync(script, `import { existsSync, appendFileSync, mkdirSync, rmdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runStewardStageCommand } from ${JSON.stringify(triage)};
import { readFailureStreak } from ${JSON.stringify(streak)};
const root = process.argv[2];
writeFileSync(join(root, 'ready-' + process.pid), 'ready');
while (!existsSync(join(root, 'go'))) await Bun.sleep(5);
const code = await runStewardStageCommand('triage', {
  root, getSecret: async () => 'synthetic',
  judge: async () => {
    mkdirSync(join(root, 'judging'));
    try {
      appendFileSync(join(root, 'answers'), 'answer\\n');
      await Bun.sleep(200);
      if (readFailureStreak(root).consecutive !== 0) throw new Error('live stage counted as killed');
      return { issue: 'ELA-1', rung: 1, dependsOn: [], priority: 1, why: 'one answer' };
    } finally { rmdirSync(join(root, 'judging')); }
  },
  deliverAlert: () => { throw new Error('unexpected alert'); },
});
process.exit(code);
`);
    const children = Array.from({ length: 2 }, () => Bun.spawn([process.execPath, script, root], { stdout: 'ignore', stderr: 'pipe' }));
    try {
      const deadline = Date.now() + 20_000;
      while (!children.every(child => existsSync(join(root, `ready-${child.pid}`)))) {
        if (children.some(child => child.exitCode !== null) || Date.now() >= deadline) throw new Error('children did not reach the start barrier');
        await Bun.sleep(10);
      }
      writeFileSync(join(root, 'go'), 'go');
      const completed = await Promise.race([
        Promise.all(children.map(async child => ({ code: await child.exited, stderr: await new Response(child.stderr).text() }))),
        Bun.sleep(20_000).then(() => { throw new Error('triage children timed out'); }),
      ]);
      const answers = readFileSync(join(root, 'answers'), 'utf8').trim().split('\n');
      const rows = JSON.parse(readFileSync(join(dir, 'triage.json'), 'utf8'));
      const state = readFailureStreak(root);
      const seen = { completed, answers, rows: rows.map((r: { issue: string; why: string }) => ({ issue: r.issue, why: r.why })), consecutive: state.consecutive, open: state.open ?? null };
      recorder.event('steward-stale-race', seen);
      if (completed.some(result => result.code !== 0 || result.stderr !== '') || answers.length !== 1 || answers[0] !== 'answer' ||
          JSON.stringify(seen.rows) !== JSON.stringify([{ issue: 'ELA-1', why: 'one answer' }]) || state.consecutive !== 0 || state.open !== undefined) {
        return { ok: false, reason: 'stale-lock-triage-race', diff: JSON.stringify(seen) };
      }
      return { ok: true };
    } finally {
      for (const child of children) { if (child.exitCode === null) child.kill(); await child.exited; }
    }
  },
}];
