import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readGraphFile } from '../graph-v2/graph-document.js';

test('rail fetch updates origin/main in a bare repository without a fetch refspec', () => {
  const root = mkdtempSync(join(tmpdir(), 'rail-fetch-'));
  const run = (command: string, args: string[], cwd = root, env = process.env) => {
    const result = spawnSync(command, args, { cwd, env, encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    return result.stdout.trim();
  };
  try {
    const source = join(root, 'source');
    const bare = join(root, 'repo.git');
    const seat = join(root, 'seat-state');
    mkdirSync(source);
    mkdirSync(seat);
    run('git', ['init', '-b', 'main', source]);
    writeFileSync(join(source, 'file'), 'first\n');
    run('git', ['add', 'file'], source);
    run('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'first'], source);
    const first = run('git', ['rev-parse', 'HEAD'], source);
    run('git', ['clone', '--bare', source, bare]);
    run('git', ['--git-dir', bare, 'update-ref', 'refs/remotes/origin/main', first]);
    writeFileSync(join(source, 'file'), 'second\n');
    run('git', ['add', 'file'], source);
    run('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'second'], source);
    const second = run('git', ['rev-parse', 'HEAD'], source);
    expect(second).not.toBe(first);
    const graph = readGraphFile(resolve(import.meta.dir, '../../graphs/ops/rail.yaml')) as { nodes: Array<{ node_id: string; input?: { run?: string } }> };
    const command = graph.nodes.find(node => node.node_id === 'fetch')?.input?.run;
    expect(typeof command).toBe('string');
    expect(run('bash', ['-c', command!], root, { ...process.env, OPS_SEAT_STATE: seat })).toBe(second);
    expect(run('git', ['--git-dir', bare, 'rev-parse', 'origin/main'])).toBe(second);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
