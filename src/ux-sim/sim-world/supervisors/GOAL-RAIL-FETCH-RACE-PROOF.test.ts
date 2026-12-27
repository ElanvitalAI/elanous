// 12-22 15:31: an approved install stopped at its first step because another process fetched the same ref at that moment, and waited 15 min.
import { expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readGraphFile } from '../../../graph-v2/graph-document.js';

const rail = readGraphFile(join(import.meta.dir, '../../../../graphs/ops/rail.yaml')) as { nodes: { node_id: string; input: { run: string; timeout_ms: number } }[] };
const fetchNode = rail.nodes.find(n => n.node_id === 'fetch')!;

function run(refusals: number) {
  const dir = mkdtempSync(join(tmpdir(), 'rail-fetch-')), git = Bun.which('git')!;
  const sh = (...args: string[]) => {
    const r = Bun.spawnSync([git, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
    if (r.exitCode) throw new Error(r.stderr.toString());
    return r.stdout.toString().trim();
  };
  sh('init', '-q', '-b', 'main', join(dir, 'origin'));
  sh('-C', join(dir, 'origin'), 'commit', '-q', '--allow-empty', '-m', 'one');
  sh('clone', '-q', '--bare', join(dir, 'origin'), join(dir, 'repo.git'));
  sh('-C', join(dir, 'origin'), 'commit', '-q', '--allow-empty', '-m', 'two');
  const bin = join(dir, 'bin'), calls = join(dir, 'fetches');
  mkdirSync(bin); mkdirSync(join(dir, 'seat-state')); writeFileSync(calls, '');
  // Only the refusal is staged. Every other call is the real git.
  writeFileSync(join(bin, 'git'), `#!/bin/bash
if [[ " $* " == *" fetch "* ]]; then
  echo x >> "${calls}"
  if [ "$(wc -l < "${calls}")" -le ${refusals} ]; then echo "error: cannot lock ref 'refs/remotes/origin/main'" >&2; exit 1; fi
fi
exec "${git}" "$@"
`);
  chmodSync(join(bin, 'git'), 0o755);
  writeFileSync(join(bin, 'sleep'), '#!/bin/bash\nexit 0\n'); chmodSync(join(bin, 'sleep'), 0o755);
  const r = Bun.spawnSync(['bash', '-c', fetchNode.input.run], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, OPS_SEAT_STATE: join(dir, 'seat-state') } });
  return { rc: r.exitCode, out: r.stdout.toString().trim(), tip: sh('-C', join(dir, 'origin'), 'rev-parse', 'main'), fetches: readFileSync(calls, 'utf8').split('\n').filter(Boolean).length };
}

test('a fetch refused because another one holds the ref is tried again in the same run', () => {
  const r = run(1);
  expect(r).toMatchObject({ rc: 0, out: r.tip, fetches: 2 });
});
test('a fetch that never works still fails the step and names no commit', () => {
  const r = run(99);
  expect(r).toMatchObject({ out: '', fetches: 5 });
  expect(r.rc).not.toBe(0);
});
