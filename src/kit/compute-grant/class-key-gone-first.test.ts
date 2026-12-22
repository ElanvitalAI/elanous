import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyClassLlm, codexEnvPath, eraseClassKey, undoClassLlm } from './codex-setup.js';

const llm = { provider: 'fixture', providerId: 'fixture', envKey: 'CLASS_TEST', profile: 'class', model: 'fixture', apiBase: 'fixture:relay', wireApi: 'responses', key: 'k'.repeat(40) };

async function pc(own: string | null, run: (w: { env: string; codex: { home: string; platform: NodeJS.Platform; protect: () => void }; stuck(): void }) => Promise<void>) {
  const home = mkdtempSync(join(tmpdir(), 'key-first-'));
  try {
    let stuck = false;
    const env = codexEnvPath(home);
    mkdirSync(join(home, '.codex'), { recursive: true });
    if (own !== null) writeFileSync(env, own);
    const codex = { home, platform: 'win32' as const, protect: () => { if (stuck) throw new Error('icacls did not come back'); } };
    expect((await applyClassLlm(llm, codex, 'g')).ok).toBe(true);
    expect(readFileSync(env, 'utf8')).toContain(llm.key);
    await run({ env, codex, stuck: () => { stuck = true; } });
  } finally { rmSync(home, { recursive: true, force: true }); }
}

// On Windows `protect` is icacls. The app stopped there for good on 12-22, so the usual undo must not need it.
for (const own of ['MINE=값\n', 'MINE=1', '']) {
  test(`the undo of an untouched .env starts no other program (${JSON.stringify(own)})`, () => pc(own, async (w) => {
    w.stuck();
    expect((await undoClassLlm(llm.envKey, w.codex, 'g')).envCleared).toBe(true);
    expect(readFileSync(w.env, 'utf8')).toBe(own);
  }));
}

test('the file has to be rewritten and that fails: the key is gone all the same, and a retry finishes', () => pc('MINE=1\r\n', async (w) => {
  writeFileSync(w.env, 'LATER=2\n', { flag: 'a' });
  const stuck = { ...w.codex, protect: () => { throw new Error('icacls did not come back'); } };
  expect((await undoClassLlm(llm.envKey, stuck, 'g')).code).toBe('env-cleanup-failed');
  expect(readFileSync(w.env, 'utf8')).not.toContain(llm.key);
  expect((await undoClassLlm(llm.envKey, w.codex, 'g')).envCleared).toBe(true);
  expect(readFileSync(w.env, 'utf8')).toBe('MINE=1\r\nLATER=2\n');
}));

test('a damaged end marker does not keep the key', () => pc('MINE=1\n', async (w) => {
  const env = readFileSync(w.env, 'utf8');
  writeFileSync(w.env, env.slice(0, env.indexOf('# end elanous')));
  eraseClassKey(w.codex, 'g');
  expect(readFileSync(w.env, 'utf8')).not.toContain(llm.key);
  expect(readFileSync(w.env, 'utf8')).toStartWith('MINE=1\n');
}));

test('another code holds the setup now: its key stays', () => pc(null, async (w) => {
  eraseClassKey(w.codex, 'earlier-grant');
  expect(readFileSync(w.env, 'utf8')).toContain(llm.key);
}));
