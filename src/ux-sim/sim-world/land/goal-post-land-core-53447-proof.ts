// Exercise the actual regression test against both the real server and a synthetic bad logger.
import { mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-53447-PROOF',
  title: 'MCP tools list logs follow the response',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const root = join(ctx.universeRoot, `mcp-${ctx.seed}-${ctx.engine}`);
    mkdirSync(join(root, 'src', 'mcp'), { recursive: true });
    for (const name of readdirSync(repo)) if (name !== 'src') symlinkSync(join(repo, name), join(root, name));
    for (const name of readdirSync(join(repo, 'src'))) if (name !== 'mcp') symlinkSync(join(repo, 'src', name), join(root, 'src', name));
    for (const name of readdirSync(join(repo, 'src', 'mcp'))) if (name !== 'server.ts' && name !== 'server.test.ts') symlinkSync(join(repo, 'src', 'mcp', name), join(root, 'src', 'mcp', name));
    const server = readFileSync(join(repo, 'src/mcp/server.ts'), 'utf8');
    const needle = 'totalToolCount: tools.length + Number(grouped),';
    if (server.split(needle).length !== 2) return simWorldFailure('server mutation target missing', 'server mutation target missing');
    writeFileSync(join(root, 'src/mcp/server.test.ts'), readFileSync(join(repo, 'src/mcp/server.test.ts')));
    const runTest = (focused: boolean) => spawnSync(process.execPath, ['test', 'src/mcp/server.test.ts', ...(focused ? ['--test-name-pattern', 'tools/list logs separate native and proxy counts for the response'] : [])], { cwd: root, encoding: 'utf8', timeout: 60000, env: { ...process.env, TMPDIR: ctx.universeRoot } });
    writeFileSync(join(root, 'src/mcp/server.ts'), server);
    const good = runTest(false);
    writeFileSync(join(root, 'src/mcp/server.ts'), server.replace(needle, 'totalToolCount: 62,'));
    const bad = runTest(true);
    const goodOutput = `${good.stdout}\n${good.stderr}`;
    const badOutput = `${bad.stdout}\n${bad.stderr}`;
    ctx.recorder.event('tools-list-regression', { goodExit: good.status, mutantExit: bad.status });
    if (good.status !== 0 || !/\b11 pass\b/.test(goodOutput) || !/\b0 fail\b/.test(goodOutput)) {
      return simWorldFailure('expected all 11 existing MCP cases to pass', `good=${good.status}\n${goodOutput}`);
    }
    if (bad.status !== 1 || !badOutput.includes('totalToolCount')) {
      return simWorldFailure('expected failing hard-coded-count mutant', `mutant=${bad.status}\n${badOutput}`);
    }
    return { ok: true };
  },
}];
