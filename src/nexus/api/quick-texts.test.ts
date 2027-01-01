import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { shareWorld } from '../../ux-sim/sim-world/nexus/share-needs-the-key.js';
import { QuickTexts } from '../../quick/texts.js';

test('owner quick texts route persists, migrates once, expands and rejects secrets', async () => {
  const root = mkdtempSync(join(tmpdir(), 'quick-texts-route-'));
  mkdirSync(join(root, 'desktop'));
  writeFileSync(join(root, 'desktop', 'snippets.json'), JSON.stringify({ old: 'old text' }));
  let world = await shareWorld(root);
  const request = (method: string, suffix = '', body?: unknown) => fetch(`${world.own}/v1/quick/texts${suffix}`, { method, headers: { authorization: `Bearer ${world.key}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  try {
    expect((await fetch(`${world.own}/v1/quick/texts`)).status).toBe(401);
    expect(await (await request('GET')).json()).toMatchObject({ texts: [{ word: 'old', text: 'old text' }] });
    expect((await request('POST', '', { word: 'hello', name: 'Hello', text: '{{date}} {{ask:name}} {{unknown}}' })).status).toBe(200);
    const missing = await (await request('POST', '/expand', { word: 'hello' })).json() as { needs: string[]; text: string };
    expect(missing.needs).toEqual(['name']);
    expect(missing.text).toContain('{{ask:name}} {{unknown}}');
    const expansion = await (await request('POST', '/expand', { word: 'hello', values: { name: 'Ada' } })).json() as { text: string; needs: string[] };
    expect(expansion.text).toMatch(/^\d{4}-\d{2}-\d{2} Ada \{\{unknown\}\}$/);
    expect(expansion.needs).toEqual([]);
    expect((await request('POST', '', { word: 'bad', name: '', text: 'password=example123' })).status).toBe(400);
    expect(readFileSync(join(root, 'nexus', 'quick-texts.sqlite')).includes('password=example123')).toBe(false);
    expect((await request('POST', '', { word: 'bad word', name: '', text: '' })).status).toBe(400);
    expect((await request('POST', '', { word: '계좌.1', name: '', text: 'account' })).status).toBe(200);
    expect((await request('DELETE', '', { word: '계좌.1' })).status).toBe(200);
    expect((await request('POST', '', { word: 'large', name: '', text: 'x'.repeat(10001) })).status).toBe(400);
    expect((await request('POST', '/expand', { word: 'missing' })).status).toBe(404);
    expect((await request('POST', '', { word: 'when', name: '', text: '{{date}} {{time}}' })).status).toBe(200);
    expect(await (await request('POST', '/expand', { word: 'when', at: { date: '2030-01-02', time: '03:04' } })).json()).toMatchObject({ text: '2030-01-02 03:04' }); // of who presses
    expect((await request('POST', '/expand', { word: 'when', at: { date: '<b>', time: '03:04' } })).status).toBe(400);
    expect((await request('DELETE', '', { word: 'when' })).status).toBe(200);
    world.stop();
    writeFileSync(join(root, 'desktop', 'snippets.json'), JSON.stringify({ again: 'wrong' }));
    world = await shareWorld(root);
    const list = await (await request('GET')).json() as { texts: Array<{ word: string; used: number }> };
    expect(list.texts.map(row => row.word)).toEqual(['hello', 'old']);
    expect(list.texts[0]?.used).toBe(1);
    expect((await request('DELETE', '', { word: 'hello' })).status).toBe(200);
    expect((await request('POST', '/expand', { word: 'hello' })).status).toBe(404);
  } finally { world.stop(); rmSync(root, { recursive: true, force: true }); }
});

test('unreadable legacy snippets are named without blocking new snippets', async () => {
  const root = mkdtempSync(join(tmpdir(), 'quick-texts-broken-'));
  mkdirSync(join(root, 'desktop', 'snippets.json'), { recursive: true });
  const world = await shareWorld(root);
  try {
    const headers = { authorization: `Bearer ${world.key}`, 'content-type': 'application/json' };
    const url = `${world.own}/v1/quick/texts`;
    expect(await (await fetch(url, { headers })).json()).toMatchObject({ texts: [], warning: 'Could not read desktop snippets.json' });
    expect((await fetch(url, { method: 'POST', headers, body: JSON.stringify({ word: 'ok', name: '', text: '' }) })).status).toBe(200);
    expect(await (await fetch(url, { headers })).json()).toMatchObject({ texts: [{ word: 'ok', text: '' }], warning: 'Could not read desktop snippets.json' });
  } finally { world.stop(); rmSync(root, { recursive: true, force: true }); }
});

test('two independent processes migrate and save concurrently without losing rows', async () => {
  const root = mkdtempSync(join(tmpdir(), 'quick-texts-processes-'));
  const legacy = join(root, 'snippets.json');
  writeFileSync(legacy, JSON.stringify({ old: 'once' }));
  const module = new URL('../../quick/texts.ts', import.meta.url).pathname;
  const code = `import { QuickTexts } from ${JSON.stringify(module)}; const s = new QuickTexts(process.argv[1], process.argv[2]); s.save(process.argv[3], '', process.argv[3]); s.close();`;
  try {
    const children = ['one', 'two'].map(word => Bun.spawn([process.execPath, '-e', code, root, legacy, word], { stdout: 'pipe', stderr: 'pipe' }));
    for (const child of children) {
      const [code, error] = await Promise.all([child.exited, new Response(child.stderr).text()]);
      expect({ code, error }).toEqual({ code: 0, error: '' });
    }
    const store = new QuickTexts(root, legacy);
    try { expect(store.list().map(row => row.word)).toEqual(['old', 'one', 'two']); } finally { store.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('interrupted SQLite transaction rolls back without losing committed snippets', async () => {
  const root = mkdtempSync(join(tmpdir(), 'quick-texts-cut-'));
  const legacy = join(root, 'none.json');
  const module = new URL('../../quick/texts.ts', import.meta.url).pathname;
  const initial = new QuickTexts(root, legacy);
  initial.save('kept', '', 'committed'); initial.close();
  const code = `import { Database } from 'bun:sqlite'; import { QuickTexts } from ${JSON.stringify(module)}; const s = new QuickTexts(process.argv[1], process.argv[2]); s.close(); const db = new Database(process.argv[1] + '/quick-texts.sqlite'); db.run('BEGIN IMMEDIATE'); db.run("INSERT INTO texts VALUES ('unfinished','','x',0,'now')"); console.log('ready'); await new Promise(() => {});`;
  const child = Bun.spawn([process.execPath, '-e', code, root, legacy], { stdout: 'pipe', stderr: 'pipe' });
  try {
    const reader = child.stdout.getReader();
    const ready = await reader.read();
    expect(new TextDecoder().decode(ready.value)).toContain('ready');
    child.kill('SIGKILL');
    await child.exited;
    const reopened = new QuickTexts(root, legacy);
    try { expect(reopened.list().map(row => row.word)).toEqual(['kept']); } finally { reopened.close(); }
  } finally { child.kill(); await child.exited; rmSync(root, { recursive: true, force: true }); }
});
