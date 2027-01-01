import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canDoFile, guestsNow, HOME_GRAPHS, offeredGraphs } from './can-do.js';
import { guestsOn } from './guest-day.js';
import { handleGuestDay } from './guest-day-http.js';

test('owner can start and end; an unauthorized request cannot change the day', async () => {
  const root = mkdtempSync(join(tmpdir(), 'guest-day-http-'));
  const send = (on: boolean, owner: boolean, offered = true) => handleGuestDay(new Request('http://localhost/v1/guest-day', { method: 'POST', body: JSON.stringify({ on, occasion: '저녁' }) }), { root, authorize: () => owner, offered: async () => offered });
  try {
    expect((await send(true, false)).status).toBe(401);
    expect(guestsNow(root)).toBe('none');
    expect((await send(true, true, false)).status).toBe(404);
    expect(guestsNow(root)).toBe('none');
    expect((await send(true, true)).status).toBe(200);
    expect(guestsNow(root)).toBe('here');
    expect((await send(false, false)).status).toBe(401);
    expect(guestsNow(root)).toBe('here');
    expect((await send(false, true)).status).toBe(200);
    expect(guestsNow(root)).toBe('none');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the owner sees and changes what a guest may start; the list outlives the evening and is never written over', async () => {
  const root = mkdtempSync(join(tmpdir(), 'guest-day-list-')), mail = join(root, 'mail.yaml'), poem = join(root, 'poem.yaml');
  writeFileSync(mail, 'graph_id: mail\nnodes: [{ node_id: a, kind: agent, recipe: run }]\nedges: []\n'); writeFileSync(poem, 'graph_id: poem\nnodes: [{ node_id: a, kind: gate }]\nedges: []\n');
  const graph = (id: string, path: string) => ({ id, title: `«${id}»`, description: '', path }), graphs = async () => [graph('mail', mail), graph('poem', poem)];
  const send = async (body?: unknown, owner = true) => { const got = await handleGuestDay(new Request('http://localhost/v1/guest-day', body ? { method: 'POST', body: JSON.stringify(body) } : {}), { root, authorize: () => owner, offered: async () => true, graphs }); return { status: got.status, body: await got.json() as { graphs: { id: string; on: boolean; fits: boolean }[] } }; };
  try {
    // A graph that runs a command is not among the choices; what is on the list but missing here is shown as such.
    expect((await send()).body.graphs).toEqual([{ id: 'poem', title: '«poem»', on: false, fits: true }] as never);
    await send({ on: true, occasion: '저녁' }); expect(offeredGraphs(root)).toEqual(HOME_GRAPHS);
    expect((await send()).body.graphs.filter((one) => one.on && !one.fits)).toHaveLength(HOME_GRAPHS.length);
    for (const bad of [{ graphs: ['mail'] }, { graphs: 'poem' }, { graphs: ['poem'], on: false }, { graphs: [1] }]) expect((await send(bad)).status).toBe(400);
    expect((await send({ graphs: [] }, false)).status).toBe(401); expect(offeredGraphs(root)).toEqual(HOME_GRAPHS);
    expect((await send({ graphs: ['poem', 'poem'] })).body.graphs).toEqual([{ id: 'poem', title: '«poem»', on: true, fits: true }] as never);
    guestsOn(root, '같은 저녁'); expect(offeredGraphs(root)).toEqual(['poem']);
    await send({ on: false }); expect(guestsNow(root)).toBe('none'); expect(offeredGraphs(root)).toEqual(['poem']);
    guestsOn(root, '다음 저녁'); expect(offeredGraphs(root)).toEqual(['poem']);
    await send({ graphs: [] }); guestsOn(root, '다음 저녁'); expect(offeredGraphs(root)).toEqual([]);
    writeFileSync(canDoFile(root), '{broken'); expect((await send({ graphs: ['poem'] })).status).toBe(500); expect(offeredGraphs(root)).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
