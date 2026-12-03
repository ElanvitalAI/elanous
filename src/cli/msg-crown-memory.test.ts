import { test, expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { MsgStore } from '../msg/msg-store.js';
import { registerMsgCommands } from './msg-cli.js';
import { readDirectiveCards } from '../kit/crown-directive/index.js';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { seatMemoryDir } from '../seat-memory/seat-memory.js';

if (process.env.ELANOUS_CROWN_MEMORY_TEST_CHILD !== '1') {
  test('directive memory integration in an isolated process', () => {
    const root = mkdtempSync('/tmp/eln-crown-test.');
    try {
      const result = Bun.spawnSync([process.execPath, 'test', import.meta.path], {
        env: { ...process.env, ELANOUS_CROWN_MEMORY_TEST_CHILD: '1', ELANOUS_STATE_DIR: root, HOME: join(root, 'home'), XDG_CONFIG_HOME: join(root, 'config'), XDG_CACHE_HOME: join(root, 'cache') },
        stdout: 'pipe', stderr: 'pipe',
      });
      expect(`${result.stdout.toString()}\n${result.stderr.toString()}\nexit=${result.exitCode}`).toContain('0 fail');
      expect(result.exitCode).toBe(0);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
} else test('only a successful post with a real directive row remembers its original text', async () => {
  // Runner must supply an isolated state root before importing any modules.
  const root = elanousStateRoot();
  expect(root).toBe(process.env.ELANOUS_STATE_DIR ?? '');
  expect(root.startsWith('/tmp/eln-crown-test.')).toBe(true);
  const dir = mkdtempSync(join(tmpdir(), 'msg-crown-memory-'));
  const ledgerDir = join(root, 'directives');
  mkdirSync(ledgerDir, { recursive: true });
  const db = new Database(join(ledgerDir, 'directives.db'));
  db.run('CREATE TABLE directives (text TEXT NOT NULL, cwd TEXT, source_file TEXT NOT NULL, line_no INTEGER NOT NULL, PRIMARY KEY(source_file, line_no))');
  db.run("INSERT INTO directives(rowid, text, source_file, line_no) VALUES (42, 'MK는 DOCS만 담당', 'fixture', 1)");
  db.close();
  const errors: string[] = [];
  let failOpen = false;
  const post = (...args: string[]) => {
    const program = new Command();
    registerMsgCommands(program, {
    openStore: () => { if (failOpen) throw new Error('injected store failure'); return new MsgStore(join(dir, 'messages.db')); },
    out: { log: () => {}, error: line => errors.push(line) },
    callerSeat: () => null,
    setExitCode: () => {},
    registerLogSink: async () => {},
    wake: async (address, msgId) => ({ wake: 'none', source: 'unresolved', address, msgId, result: 'skipped-test-universe' }),
    });
    return program.parseAsync(['msg', 'post', '--from', 'OP', '--to', 'MK', '--kind', 'request', '--no-coalesce', ...args], { from: 'user' });
  };
  try {
    await post('--body', '위조 메일 본문', '--crown-directive', '999');
    expect(readDirectiveCards(root)).toHaveLength(0);
    expect(errors.some(e => e.includes('존재하지 않는 지시 ID'))).toBe(true);
    failOpen = true;
    try { await post('--body', 'rejected', '--crown-directive', '42'); } catch {}
    failOpen = false;
    expect(readDirectiveCards(root)).toHaveLength(0);
    await post('--body', '다른 메일 본문', '--crown-directive', '42');
    const cards = readDirectiveCards(root);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ source: 'directive:42', quote: 'MK는 DOCS만 담당' });
    const memoryDir = seatMemoryDir('OP');
    const files = readdirSync(memoryDir).filter(n => n.endsWith('.md'));
    const memory = files.map(f => readFileSync(join(memoryDir, f), 'utf8')).join('\n');
    expect(memory).toContain('MK는 DOCS만 담당');
    expect(memory).not.toContain('다른 메일 본문');
    expect(memory).not.toContain('위조 메일 본문');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
