import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFenceAnswer, type AskHost } from './fence-answer.js';
import { hqFenceDecision } from './hq.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const T = 4_000_000_000;
// source: 내부 문서 `HOST-SCHEDULE-INTERNAL` (the values of graphs/policies/hq-fence-answer.yaml with a shorter wait)
const SHORT = { fresh_sec: 60, renew_sec: 40, limit_sec: 1, standby_after_sec: 0.1 };
function made(ask: AskHost) {
  const root = mkdtempSync(join(tmpdir(), 'fence-answer-')); dirs.push(root);
  return createFenceAnswer({ ask, policy: SHORT,
    hq: { config: { arbiter: 'arbiter-1', standby: 'standby-1', hostName: 'hq-1' }, hostPath: join(root, 'none'), localPath: join(root, 'state', 'hq', 'local.json'), now: () => T } });
}

// The server's road to the subscription login runs through these two files. A waiting question there holds up every phone, page and terminal.
test('no request road of the server asks the waiting way', () => {
  for (const file of ['src/oauth/codex.ts', 'src/nexus/config/secrets/vault/store.ts']) {
    const source = readFileSync(join(import.meta.dir, '../..', file), 'utf8');
    expect(source).toContain('hqFenceAnswer().decide(');
    expect(source.replace(/^\s*(?:\/\/|\*).*$/gmu, '')).not.toContain('hqFenceDecision(');
  }
  expect(readFileSync(join(import.meta.dir, 'fence-answer.ts'), 'utf8')).not.toMatch(/spawnSync|execFileSync|execSync/u);
});

test('while the server keeps an answer, a synchronous caller reads it and asks no host; afterwards it asks for itself again', async () => {
  let asked = 0;
  const answer = made(async () => { asked++; return { status: 0, stdout: `${T}\n----\n${JSON.stringify({ holder: 'hq-1', generation: 3, acquiredAt: T, renewedAt: T, ttlSeconds: 1500, views: {}, dualUnreachableStreak: 0 })}` }; });
  const kept = answer.keep();
  try {
    expect(hqFenceDecision('ledger-cli')).toEqual({ run: false, reason: 'no-answer' });
    await kept.first;
    expect(hqFenceDecision('ledger-cli')).toMatchObject({ run: true, reason: 'holder', holder: 'hq-1' });
    expect(asked).toBe(1);
  } finally { kept.stop(); }
  // A caller that brings its own world is never answered from the server's memory.
  const store = { read: () => { throw new Error('unreachable'); }, cas: () => false };
  expect(hqFenceDecision('ledger-cli', { config: { hostName: 'other', arbiter: 'x' }, store, localPath: join(tmpdir(), 'fence-answer-none', 'hq', 'local.json'), ssh: () => ({ status: 1, stdout: '', stderr: '' }) }).run).toBe(false);
});

test('the standby is asked only when the arbiter is silent, and a higher generation there refuses', async () => {
  const hosts: string[] = [], root = mkdtempSync(join(tmpdir(), 'fence-answer-')); dirs.push(root);
  const { mkdirSync, writeFileSync } = await import('node:fs'); mkdirSync(join(root, 'state', 'hq'), { recursive: true });
  writeFileSync(join(root, 'state', 'hq', 'local.json'), JSON.stringify({ holder: 'hq-1', generation: 3, confirmedAt: T, ttlSeconds: 1500 }));
  const answer = createFenceAnswer({ policy: SHORT,
    ask: async host => { hosts.push(host); return host === 'arbiter-1' ? { status: 255, stdout: '' } : { status: 0, stdout: '{"holder":"standby-1","generation":4}' }; },
    hq: { config: { arbiter: 'arbiter-1', standby: 'standby-1', hostName: 'hq-1' }, hostPath: join(root, 'none'), localPath: join(root, 'state', 'hq', 'local.json'), now: () => T } });
  expect(await answer.decide('ledger-cli')).toMatchObject({ run: false, reason: 'stale-generation', generation: 4 });
  expect(hosts).toEqual(['arbiter-1', 'standby-1']);
});

test('an old answer refuses at once and starts one question, so the next synchronous caller finds a fresh one', async () => {
  let asked = 0, at = T, answered = () => {};
  const root = mkdtempSync(join(tmpdir(), 'fence-answer-')); dirs.push(root);
  const answer = createFenceAnswer({ policy: SHORT, ask: async () => { asked++; await new Promise<void>(done => { answered = done; });
    return { status: 0, stdout: `${at}\n----\n${JSON.stringify({ holder: 'hq-1', generation: 3, acquiredAt: at, renewedAt: at, ttlSeconds: 1500, views: {}, dualUnreachableStreak: 0 })}` }; },
    hq: { config: { arbiter: 'arbiter-1', hostName: 'hq-1' }, hostPath: join(root, 'none'), localPath: join(root, 'state', 'hq', 'local.json'), now: () => at } });
  const first = answer.decide('ledger-cli'); answered(); expect((await first).run).toBe(true);
  at += 3600;   // the computer slept
  for (let i = 0; i < 5; i++) expect(answer.now('ledger-cli')).toMatchObject({ run: false, reason: 'no-answer' });
  expect(asked).toBe(2);
  answered(); await Bun.sleep(0);
  expect(answer.now('ledger-cli')).toMatchObject({ run: true, reason: 'holder' });
  expect(asked).toBe(2);
});
