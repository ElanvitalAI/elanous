import { afterAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { actionFolders } from './list.js';
import { listOwnScripts, ownScripts, pressScript } from './own-run.js';
import { approveScript, reviewScript } from './own-scripts.js';
import { runAction, type ActionHands } from './run.js';

const root = mkdtempSync(join(tmpdir(), 'own-run-')), folders = { ...actionFolders(), mine: join(root, 'actions') };
mkdirSync(folders.mine); afterAll(() => rmSync(root, { recursive: true, force: true }));
function script(id: string, body: string, takes = 'none', more = '') {
  writeFileSync(join(folders.mine, `${id}.sh`), `#!/bin/sh\n# elanous-action: {"id":"${id}","name":{"en":"${id}","ko":"${id}"},"takes":"${takes}"${more}}\n${body}\n`);
  approveScript(root, reviewScript(root, `${id}.sh`)); return ownScripts(folders).find((one) => one.id === id)!;
}

test('a failed script says its last line, and the daemon keeps its own keys', async () => {
  process.env.OWN_RUN_TEST_TOKEN = 'inside';
  try {
    expect(await pressScript(script('fails', 'echo "no room" >&2; exit 3'), {}, 'en', { folders })).toEqual({ status: 502, body: { error: 'script-failed', said: 'It failed: no room' } });
    expect((await pressScript(script('looks', 'echo "[$OWN_RUN_TEST_TOKEN]"; pwd'), {}, 'en', { folders })).status).toBe(200);
  } finally { delete process.env.OWN_RUN_TEST_TOKEN; }
  const kept = JSON.parse(readFileSync(join(root, 'action-runs', 'looks.json'), 'utf8')) as { lines: string[] };
  expect(kept.lines[0]).toBe('[]'); expect(kept.lines[1]).toEndWith('/actions');
  expect(listOwnScripts(folders).find((one) => one.id === 'fails')?.last).toMatchObject({ ok: false, said: 'It failed: no room' });
});

test('a longer one is answered at once, and until it ends no second one begins', async () => {
  const slow = script('slow', 'sleep 1; echo over');
  expect((await pressScript(slow, {}, 'ko', { folders, answerMs: 50 })).body.said).toBe('하고 있어요. 끝나면 알려 드려요');
  expect((await pressScript(slow, {}, 'ko', { folders })).body.error).toBe('busy');
  for (let i = 0; i < 100 && !listOwnScripts(folders).find((one) => one.id === 'slow')?.last; i++) await Bun.sleep(50);
  expect(listOwnScripts(folders).find((one) => one.id === 'slow')?.last).toMatchObject({ ok: true, said: 'over' });
});

test('an event starts no script', async () => {
  script('byhand', 'echo hi', 'none', ',"asks":false');
  const hands = { inside: async () => Response.json({}), waits: () => 0, runs: () => 0 } as unknown as ActionHands;
  expect((await runAction({ action: 'byhand' }, hands, { lang: 'en', folders, harmlessEvent: true })).status).toBe(404);
  expect((await runAction({ action: 'byhand' }, hands, { lang: 'en', folders })).body).toEqual({ ok: true, said: 'hi' });
});

test('a script asks first unless its owner wrote otherwise, and a changed one says that it must be read again', async () => {
  const asked: string[] = [], hands = { asks: { askScript: async (one: { id: string }) => { asked.push(one.id); return { status: 409, body: { error: 'needs-yes' } }; } } } as unknown as ActionHands;
  script('asking', 'echo hi', 'text');
  expect((await runAction({ action: 'asking' }, hands, { lang: 'en', folders })).body.error).toBe('needs-text'); expect(asked).toEqual([]);
  expect((await runAction({ action: 'asking', with: { text: 'x' } }, hands, { lang: 'en', folders })).body.error).toBe('needs-yes'); expect(asked).toEqual(['asking']);
  writeFileSync(join(folders.mine, 'asking.sh'), '#!/bin/sh\necho other\n');
  expect(await runAction({ action: 'asking', with: { text: 'x' } }, hands, { lang: 'ko', folders })).toEqual({ status: 409, body: { error: 'changed', said: '스크립트가 바뀌었어요. 컴퓨터에서 다시 확인해 주세요' } });
  expect((await runAction({ action: '../asking' }, hands, { lang: 'ko', folders })).status).toBe(404);
});

test('what a script leaves running ends with it, and does not hold its answer', async () => {
  const leaves = script('leaves', 'sleep 30 & echo $! > left; echo over'), began = Date.now();
  expect((await pressScript(leaves, {}, 'en', { folders })).body.said).toBe('over');
  expect(Date.now() - began).toBeLessThan(4000); // not-policy: far below the thirty seconds of what it left
  const left = Number(readFileSync(join(folders.mine, 'left'), 'utf8'));
  await Bun.sleep(100);
  expect(() => process.kill(left, 0)).toThrow();
});

test('words that read as an option do not go into a script that runs at one press', async () => {
  const quick = script('quick', 'echo "$1"', 'text', ',"asks":false');
  expect((await pressScript(quick, { text: '--all' }, 'en', { folders })).body.error).toBe('reads-as-option');
  expect((await pressScript(quick, { text: 'a - b' }, 'en', { folders })).body.said).toBe('a - b');
});

test('the record retains only the first twenty physical output lines, including empty ones', async () => {
  const output = script('lines', `printf '\\n'; i=1; while [ "$i" -le 21 ]; do echo "line $i"; i=$((i+1)); done`);
  expect((await pressScript(output, {}, 'en', { folders })).body.said).toBe('line 21');
  const kept = JSON.parse(readFileSync(join(root, 'action-runs', 'lines.json'), 'utf8')) as { lines: string[] };
  expect(kept.lines).toHaveLength(20);
  expect(kept.lines[0]).toBe('');
  expect(kept.lines[19]).toBe('line 19');
});
