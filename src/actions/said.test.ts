import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { saidAction } from './said.js';
import type { ActionHands } from './run.js';

test('exact, unambiguous titles use the action door and preserve its approval', async () => {
  const root = mkdtempSync(join(tmpdir(), 'said-action-'));
  const folders = { ours: join(root, 'ours'), mine: join(root, 'mine') };
  mkdirSync(folders.ours); mkdirSync(folders.mine);
  const put = (name: string, text: string) => writeFileSync(join(folders.ours, `${name}.yaml`), text);
  put('look', 'version: action@1\nid: look\ntitle: { ko: 상태, en: Status }\nkind: look\nrun: { do: status }\n');
  put('send', 'version: action@1\nid: send\ntitle: { ko: 보내기, en: Send }\nkind: send-out\nrun:\n  work: { ko: 보내기, en: Send it }\n');
  let asks = 0;
  const hands = { inside: async () => new Response(), waits: () => 2, runs: () => 3,
    asks: { ask: async () => { asks++; return { status: 409, body: { error: 'needs-yes' } }; } } } as unknown as ActionHands;
  try {
    expect((await saidAction(' Status ', hands, folders))?.body.said).toBe('2 waiting for you · 3 running');
    expect(await saidAction('Please check Status', hands, folders)).toBeNull();
    expect(await saidAction('Send', hands, folders)).toEqual({ status: 409, body: { error: 'needs-yes' } });
    expect(asks).toBe(1);
    put('duplicate', 'version: action@1\nid: duplicate\ntitle: { ko: 중복, en: Status }\nkind: look\nrun: { do: status }\n');
    expect(await saidAction('Status', hands, folders)).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
