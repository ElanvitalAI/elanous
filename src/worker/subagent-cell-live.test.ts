import { expect, test } from 'bun:test';
import { mkdtemp, writeFile, readFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { runLiveSubagentCellFanout } from './subagent-cell-live.js';
import type { dispatchAgent } from '../skills/tools/agent.js';

for (const passes of [true, false]) test(`live cell returns green only after focused tests pass: ${passes}`, async () => {
  const repo = await mkdtemp(join(tmpdir(), 'cell-proof-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });
  const files = Array.from({ length: 6 }, (_, i) => `part${i}.ts`);
  const groups = [files.slice(0, 2), files.slice(2, 4), files.slice(4, 5), files.slice(5)];
  const snapshots = new Set<string>();
  const children: string[] = []; const coordinatorEfforts: unknown[] = [];
  try {
    git('init');
    await Promise.all(files.map(f => writeFile(join(repo, f), 'export const value = 0;\n')));
    await writeFile(join(repo, 'proof.test.ts'), `import {test,expect} from 'bun:test'; test('actual gate',()=>expect(${passes}).toBe(true));`);
    git('add', '.'); git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'snapshot');
    const head = git('rev-parse', 'HEAD').toString();
    const dispatch: typeof dispatchAgent = async (args, opts) => {
      children.push(opts!.cwd!);
      expect(opts!.hostTools).toEqual([]); expect(opts!.resolveAgentDef!('cell')!.tools).toEqual([]);
      if (args.description === 'Cell coordinator') {
        coordinatorEfforts.push(opts!.resolveAgentDef!('cell')!.effort);
        if (coordinatorEfforts.length === 1) throw new Error('transient coordinator failure');
      }
      let output = '';
      if (args.description === 'Cell coordinator') output = JSON.stringify(groups.map((files, i) => ({ id: String(i), kind: 'make', files })));
      else if (args.description === 'Cell verification') output = '{"ok":true}';
      else {
        snapshots.add(String(args.prompt).match(/Snapshot ([a-f0-9]+)/)![1]!);
        const contents = JSON.parse(String(args.prompt).split('\n')[2]!);
        output = JSON.stringify(Object.fromEntries(Object.keys(contents).map(f => [f, 'export const value = 1;\n'])));
      }
      return { output, agent: 'cell', durationMs: 0, maxTurns: 1, taskId: 'fixture' };
    };
    const result = await runLiveSubagentCellFanout({ goal: 'Update values', files, tests: ['proof.test.ts'], workdir: repo }, { dispatch, density: () => 4, observe() {} });
    expect(coordinatorEfforts).toEqual(['trivial', 'low']);
    expect(result.status).toBe(passes ? 'green' : 'blocked');
    if (passes) expect(result.patch!.match(/^diff --git/gm)).toHaveLength(6);
    expect([...snapshots]).toEqual([head.trim()]); expect(git('status', '--porcelain').toString()).toBe('');
    expect(await readFile(join(repo, files[0]!), 'utf8')).toContain('value = 0');
    for (const child of new Set(children)) await expect(access(child)).rejects.toThrow();
  } finally { await rm(repo, { recursive: true, force: true }); }
});
