import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { resolveMemoryStore } from '../../../seat-memory/memory-store.js';
import { memoryCliTypeErrors } from './memory-cli-type-proof.js';

function undoOnce(source: string, current: string, previous: string): string {
  const first = source.indexOf(current);
  if (first < 0 || source.indexOf(current, first + current.length) !== -1) {
    throw new Error('Expected exactly one repair to undo');
  }
  return source.slice(0, first) + previous + source.slice(first + current.length);
}

test('recorded memory CLI TS2345 returns without both repairs and disappears with them', () => {
  const repo = resolve(import.meta.dir, '../../../..');
  const scratch = mkdtempSync(join(tmpdir(), 'memory-cli-type-regression-'));
  try {
    const cliPath = 'src/cli/memory-cli.ts';
    const storePath = 'src/seat-memory/memory-store.ts';
    const cli = undoOnce(readFileSync(join(repo, cliPath), 'utf8'),
      "type FileStore = Exclude<MemoryStore, { kind: 'user' | 'bot' }>;",
      "type FileStore = Exclude<MemoryStore, { kind: 'user' }>;");
    const store = undoOnce(readFileSync(join(repo, storePath), 'utf8'),
      "export function resolveMemoryStore(cwd: string): Exclude<MemoryStore, { kind: 'bot' }>;\nexport function resolveMemoryStore(cwd: string, deps: MemoryStoreDeps): MemoryStore;\n", '');
    for (const [path, text] of [[cliPath, cli], [storePath, store]] as const) {
      const file = join(scratch, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
    }
    const original = memoryCliTypeErrors(scratch);
    const diagnostic = `TS2345: Argument of type '"bot" | "seat" | "project"' is not assignable to parameter of type '"seat" | "project" | "global"'.   Type '"bot"' is not assignable to type '"seat" | "project" | "global"'.`;
    console.log(`recorded state: ${original.join('\n')}`);
    expect(original).toContain(diagnostic);
    expect(memoryCliTypeErrors(repo)).toEqual([]);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('explicit bot memory remains separate from the default session store', () => {
  const root = mkdtempSync(join(tmpdir(), 'memory-store-scope-regression-'));
  try {
    const bot = resolveMemoryStore(join(root, 'cwd'), { scope: 'bot', botId: 'chart', baseRoot: root, env: {} });
    expect(bot).toMatchObject({ kind: 'bot', bot: 'chart', dir: join(root, 'bots', 'chart') });
    const session = resolveMemoryStore(join(root, 'cwd'), { baseRoot: root, env: { ELANOUS_LLM_MODE: 'fake' } });
    expect(session.kind).not.toBe('bot');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
