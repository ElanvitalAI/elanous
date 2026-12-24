// Real command and actual Bun execution in an isolated Git repository.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'QUALITY-TEST-HISTORY', title: 'Record test history and identify three first failing commits',
  async run(ctx) {
    const cwd = join(ctx.universeRoot, 'fixture');
    mkdirSync(cwd, { recursive: true });
    const cli = join(import.meta.dir, '../../../kit/quality/history.ts');
    const reportCli = join(import.meta.dir, '../../../kit/quality/junit-report.ts');
    const run = (command: string, args: string[]) => spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 20_000 });
    const missing = run(process.execPath, [reportCli, join(cwd, 'missing.xml')]);
    if (missing.status !== 1 || !missing.stderr.includes('Could not read test report')) return simWorldFailure('Unreadable report was not rejected');
    const git = (...args: string[]) => {
      const result = run('git', args);
      if (result.status !== 0) throw new Error(`git ${args[0]}: ${result.stderr}`);
      return result.stdout.trim();
    };
    git('init', '-q'); git('config', 'user.email', 'sim@example.invalid'); git('config', 'user.name', 'Sim');
    const commits: string[] = [];
    for (let i = 0; i < 3; i++) {
      const tests = ['a', 'b', 'c'].map((name, index) => `test('${name}',()=>expect(${i !== index}).toBe(true));`).join('\n');
      writeFileSync(join(cwd, 'sample.test.ts'), `import { test, expect } from 'bun:test';\n${tests}\n`);
      git('add', 'sample.test.ts'); git('commit', '-qm', `fixture ${i}`); commits.push(git('rev-parse', 'HEAD'));
      const record = run(process.execPath, [cli, 'run', 'sample.test.ts']);
      if (record.status !== 1) return simWorldFailure(`failed test was not recorded: ${record.status} ${record.stderr}`);
    }
    for (const [index, name] of ['a', 'b', 'c'].entries()) {
      const show = run(process.execPath, [cli, 'show', 'sample.test.ts', name]);
      ctx.recorder.event('quality.history', { name, status: show.status, stdout: show.stdout });
      if (show.status !== 0 || !show.stdout.includes(`first failing commit: ${commits[index]}\n`)) return simWorldFailure(`wrong first red ${name}: ${show.stdout} ${show.stderr}`);
      const lines = show.stdout.trim().split('\n');
      if (lines.length !== 5 || !lines.slice(2).every(line => /\t(?:passed|failed)\t\d+(?:\.\d+)?s\t[0-9a-f]{40}$/.test(line))) return simWorldFailure(`missing measured history for ${name}: ${show.stdout}`);
    }
    writeFileSync(join(cwd, 'sample.test.ts'), `import { test, expect } from 'bun:test';\n${['a', 'b', 'c'].map(name => `test('${name}',()=>expect(true).toBe(true));`).join('\n')}\n`);
    git('add', 'sample.test.ts'); git('commit', '-qm', 'all pass');
    const newestCommit = git('rev-parse', 'HEAD');
    for (let i = 0; i < 49; i++) {
      if (run(process.execPath, [cli, 'run', 'sample.test.ts']).status !== 0) return simWorldFailure('Could not record passing history');
    }
    const shown = run(process.execPath, [cli, 'show', 'sample.test.ts', 'a']);
    ctx.recorder.event('quality.history.last50', { name: 'a', status: shown.status, stdout: shown.stdout });
    const lines = shown.stdout.trim().split('\n');
    if (shown.status !== 0 || lines.length !== 52 || lines[1] !== `first failing commit: ${commits[0]}` || !lines.slice(2).every(line => /\tpassed\t\d+(?:\.\d+)?s\t[0-9a-f]{40}$/.test(line)) || !lines.slice(2, 51).every(line => line.endsWith(`\t${newestCommit}`)) || !lines[51]!.endsWith(`\t${commits[2]}`)) return simWorldFailure('Shipped command did not show the last 50 timed results and first red');
    return { ok: true };
  },
}];
