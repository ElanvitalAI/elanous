import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CAUSE-ELSEWHERE-D58A020AD8',
    title: 'Agent mocks are restored after work-together tests',
    async run(ctx) {
      const root = resolve(import.meta.dir, '../../../..');
      const probeRoot = mkdtempSync(join(ctx.universeRoot, 'agent-mock-probe-'));
      const probe = join(probeRoot, 'after-work-together.test.ts');
      const report = join(probeRoot, 'results.xml');
      writeFileSync(probe, `
import { expect, test } from 'bun:test';
import { dispatchAgent } from ${JSON.stringify(join(root, 'src/skills/tools/agent.js'))};

test('dispatchAgent remains real after member test', async () => {
  await expect(dispatchAgent({}, {})).rejects.toThrow('Agent: description is required');
});
`);
      try {
        const child = Bun.spawn([
          process.execPath,
          'test',
          '--reporter=junit',
          `--reporter-outfile=${report}`,
          join(root, 'src/skills/tools/work-together-member.test.ts'),
          probe,
        ], {
          cwd: root,
          stdout: 'pipe',
          stderr: 'pipe',
          env: { ...process.env, TMPDIR: ctx.universeRoot },
        });
        const [stdout, stderr, code] = await Promise.all([
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
          child.exited,
        ]);
        const output = `${stdout}\n${stderr}`;
        if (code !== 0) return simWorldFailure(output, 'agent mock restoration focused test');
        const reportXml = readFileSync(report, 'utf8');
        if (!reportXml.includes('<testcase name="dispatchAgent remains real after member test"')) {
          return simWorldFailure(output, reportXml);
        }
        if (!reportXml.includes('<testcase name="brain credit refusal is propagated without another dispatch"')) {
          return simWorldFailure(output, reportXml);
        }
        ctx.recorder.event('agent-mock.restored', {
          focusedTest: 'src/skills/tools/work-together-member.test.ts',
          dispatchCheck: 'dispatchAgent remains real after member test',
        });
        return { ok: true };
      } finally {
        rmSync(probeRoot, { recursive: true, force: true });
      }
    },
  },
];
