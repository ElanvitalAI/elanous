// CAUSE-ELSEWHERE-E5BC2B767B — run the real parity test across a simulated clock boundary.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const testName = 'authenticated HTTP and chat runtime return the same JSON from isolated release, decision, seat and context ledgers';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-E5BC2B767B',
  title: 'Context parity survives a minute boundary',
  async run(ctx) {
    let source = readFileSync(join(repo, 'src/context-bus/context-now.test.ts'), 'utf8');
    // Relocate imports, not the test logic, into this isolated universe.
    source = source.replace(/(from\s+['"])(\.{1,2}\/[^'"]+)(['"])/g,
      (_all, before: string, path: string, after: string) => `${before}${resolve(repo, 'src/context-bus', path)}${after}`);
    const beforeHttp = "    const response = await run(request({ authorization: 'Bearer owner-token' }));";
    const beforeChat = "    const chat = await runtime.run({ topic: 'K6' }, { surface: 'skill' }) as ContextNowAnswer;";
    if (!source.includes(beforeHttp) || !source.includes(beforeChat)) {
      return simWorldFailure('parity test entry missing', 'parity test entry missing');
    }
    const testEntry = `test('${testName}', async () => {`;
    if (!source.includes(testEntry)) return simWorldFailure('parity test missing', 'parity test missing');
    source = source.replace(testEntry, testEntry + "\n  setSystemTime(new Date('2026-10-03T04:00:59.999Z')); ");
    source = source.replace(beforeHttp, "    setSystemTime(new Date('2026-10-03T04:00:59.999Z'));\n" + beforeHttp);
    source = source.replace(beforeChat, "    setSystemTime(new Date('2026-10-03T04:01:00.000Z'));\n" + beforeChat);
    // Assertions are independent literals; they also establish that the simulated clock crossed the boundary.
    const clockChecks = "    expect(http.at).toBe('2026-10-03T04:00:00.000Z');\n    expect(chat.at).toBe('2026-10-03T04:01:00.000Z');\n";
    source = source.replace(beforeChat, beforeChat + '\n' + clockChecks);
    const testPath = join(ctx.universeRoot, 'context-now-boundary.test.ts');
    writeFileSync(testPath, source);
    const child = Bun.spawnSync([process.execPath, 'test', testPath, '-t', testName], {
      cwd: repo, stdout: 'pipe', stderr: 'pipe',
    });
    const output = new TextDecoder().decode(child.stdout) + new TextDecoder().decode(child.stderr);
    ctx.recorder.event('boundary-parity', { exitCode: child.exitCode, output });
    if (child.exitCode !== 0 || !output.includes('1 pass') || !output.includes('0 fail')) {
      return simWorldFailure('boundary parity test failed', output);
    }
    return { ok: true };
  },
}];
