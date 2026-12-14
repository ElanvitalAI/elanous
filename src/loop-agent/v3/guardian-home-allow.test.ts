import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { lintAgentDir } from './agent-yaml.js';
import { hostLayoutHomeDirs } from '../../worker/host-layout.js';

test('guardian derives host-layout roots without generic unconditional exceptions', () => {
  const guardian = resolve(import.meta.dir, '../../../graphs/loop-agents/guardian');
  const raw = parse(readFileSync(resolve(guardian, 'host-baseline.yaml'), 'utf8'));
  const item = raw.items.find((i: { id: string }) => i.id === 'home-dirs-new');
  expect(item.sense.dirs.allow_from).toBe('host_layout');
  for (const name of ['work', 'tmp', 'temp', 'source', 'mirror', 'log', 'scratchpad', 'docs', 'src', 'development', 'dotfiles', 'backups', 'go', 'bin', 'node_modules', 'outbox']) {
    expect(item.sense.dirs.allow).not.toContain(name);
  }
  const lint = lintAgentDir(guardian);
  expect(lint.errors).toEqual([]);
  const compiled = lint.compiled!.subs.find(s => s.id === 'host-baseline')!.stateConverge!.items.find(i => i.id === 'home-dirs-new')!;
  for (const name of hostLayoutHomeDirs()) expect(compiled.sense.allow).toContain(name);
});
