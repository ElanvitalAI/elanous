import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { cancelPlace, readPlaces, requestPlace, settlePlace, type PlaceWorld } from './clone-places.js';

test('simultaneous requests share one FIFO and restart as running PCs end', async () => {
  const root = mkdtempSync(join(tmpdir(), 'places-')); const path = join(root, 'book.json');
  const states = new Map<string, 'stopped' | 'running'>();
  let free = 20_480;
  const world: PlaceWorld = { freeMb: () => free, state: vm => states.get(vm) ?? 'stopped', ownerAlive: () => true, usedMb: () => null, now: () => 1 };
  const requests = Array.from({ length: 5 }, (_, i) => ({ id: String(i), vm: `pc-${i}`, mb: 4096, owner: i + 1, since: 1, until: 100 }));
  try {
    const results = await Promise.all(requests.map(r => requestPlace(path, r, 8192, world)));
    expect(results.filter(r => r.admitted).length).toBe(3);
    expect(results.filter(r => !r.admitted).map(r => !r.admitted && r.position)).toEqual([1, 2]);
    for (let i = 0; i < 3; i++) { states.set(`pc-${i}`, 'running'); await settlePlace(path, String(i), true, world); }
    free = 10_000;
    expect((await requestPlace(path, requests[3]!, 8192, world)).admitted).toBe(false);
    free = 20_480;
    states.set('pc-0', 'stopped');
    expect((await requestPlace(path, requests[4]!, 8192, world)).admitted).toBe(false);
    expect((await requestPlace(path, requests[3]!, 8192, world)).admitted).toBe(true);
    states.set('pc-3', 'running'); await settlePlace(path, '3', true, world);
    states.set('pc-1', 'stopped');
    expect((await requestPlace(path, requests[4]!, 8192, world)).admitted).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('ample memory admits without querying other PCs and shortage still rechecks them', async () => {
  const root = mkdtempSync(join(tmpdir(), 'places-fast-')); const path = join(root, 'book.json');
  let free = 8192;
  const observed: string[] = [];
  const world: PlaceWorld = { freeMb: () => free, state: vm => { observed.push(vm); return 'stopped'; }, ownerAlive: () => true, usedMb: () => null, now: () => 1 };
  const req = (id: string) => ({ id, vm: id, mb: 4096, owner: 1, since: 1, until: 100 });
  try {
    expect((await requestPlace(path, req('one'), 0, world)).admitted).toBe(true);
    expect((await requestPlace(path, req('two'), 0, world)).admitted).toBe(true);
    expect(observed).toEqual([]);
    free = 4096;
    expect((await requestPlace(path, req('three'), 0, world)).admitted).toBe(false);
    expect(observed).toEqual(['one', 'two']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('five independent processes cannot claim more than three places', async () => {
  const root = mkdtempSync(join(tmpdir(), 'places-process-'));
  const path = join(root, 'book.json');
  const moduleUrl = pathToFileURL(join(import.meta.dir, 'clone-places.ts')).href;
  const script = `import { requestPlace } from ${JSON.stringify(moduleUrl)};
    const id = process.argv[1], path = process.argv[2];
    const world = {freeMb:()=>20480, state:()=> 'stopped', ownerAlive:()=>true, usedMb:()=>null, now:()=>1};
    const result = await requestPlace(path, {id, vm:id, mb:4096, owner:process.pid, since:1, until:100}, 8192, world);
    console.log(result.admitted ? 'admitted' : 'waiting');`;
  try {
    const children = Array.from({ length: 5 }, (_, i) => Bun.spawn(['bun', '-e', script, String(i), path], { stdout: 'pipe', stderr: 'pipe' }));
    const answers = await Promise.all(children.map(async child => ({ code: await child.exited, out: (await new Response(child.stdout).text()).trim(), err: await new Response(child.stderr).text() })));
    expect(answers.filter(a => a.code !== 0)).toEqual([]);
    expect(answers.filter(a => a.out === 'admitted').length).toBe(3);
    expect(answers.filter(a => a.out === 'waiting').length).toBe(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a reported start retains its place until running is observed and then it ends', async () => {
  const root = mkdtempSync(join(tmpdir(), 'places-start-')); const path = join(root, 'book.json');
  let state: 'stopped' | 'running' | 'unknown' = 'stopped';
  const world: PlaceWorld = { freeMb: () => 4096, state: () => state, ownerAlive: () => true, usedMb: () => null, now: () => 1 };
  try {
    const req = { id: '1', vm: 'pc', mb: 4096, owner: 1, since: 1, until: 100 };
    await requestPlace(path, req, 0, world);
    await settlePlace(path, '1', true, world);
    expect((await readPlaces(path, world)).claims.length).toBe(1);
    state = 'unknown';
    expect((await readPlaces(path, world)).claims.length).toBe(1);
    state = 'running';
    expect((await readPlaces(path, world)).claims.length).toBe(1);
    state = 'stopped';
    expect((await readPlaces(path, world)).claims.length).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('dead owners release stopped PCs but not running PCs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'places-')); const path = join(root, 'book.json');
  let alive = true; let state: 'stopped' | 'running' = 'stopped';
  const world: PlaceWorld = { freeMb: () => 4096, state: () => state, ownerAlive: () => alive, usedMb: () => null, now: () => 1 };
  try {
    const req = { id: '1', vm: 'pc', mb: 4096, owner: 1, since: 1, until: 100 };
    expect((await requestPlace(path, req, 0, world)).admitted).toBe(true);
    state = 'running'; alive = false;
    expect((await readPlaces(path, world)).claims.length).toBe(1);
    state = 'stopped';
    expect((await readPlaces(path, world)).claims.length).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('cancelling waits removes stopped claims but retains unknown and running claims', async () => {
  const root = mkdtempSync(join(tmpdir(), 'places-cancel-')); const path = join(root, 'book.json');
  let state: 'stopped' | 'running' | 'unknown' = 'stopped';
  const world: PlaceWorld = { freeMb: () => 4096, state: () => state, ownerAlive: () => true, usedMb: () => null, now: () => 1 };
  const req = (id: string) => ({ id, vm: id, mb: 4096, owner: 1, since: 1, until: 100 });
  try {
    await requestPlace(path, req('one'), 0, world);
    await requestPlace(path, req('two'), 0, world);
    await cancelPlace(path, 'two', world);
    await cancelPlace(path, 'two', world);
    expect((await readPlaces(path, world)).waiting).toEqual([]);
    state = 'unknown';
    await cancelPlace(path, 'one', world);
    expect((await readPlaces(path, world)).claims.length).toBe(1);
    state = 'running';
    await cancelPlace(path, 'one', world);
    expect((await readPlaces(path, world)).claims.length).toBe(1);
    state = 'stopped';
    await cancelPlace(path, 'one', world);
    expect((await readPlaces(path, world)).claims.length).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('only measured usage is credited; unreadable books fail closed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'places-')); const path = join(root, 'book.json');
  let used: number | null = null;
  const world: PlaceWorld = { freeMb: () => 4096, state: () => 'running', ownerAlive: () => true, usedMb: () => used, now: () => 1 };
  const req = (id: string) => ({ id, vm: id, mb: 4096, owner: 1, since: 1, until: 100 });
  try {
    expect((await requestPlace(path, req('1'), 0, world)).admitted).toBe(true);
    expect((await requestPlace(path, req('2'), 0, world)).admitted).toBe(false);
    used = 4096;
    expect((await requestPlace(path, req('2'), 0, world)).admitted).toBe(true);
    writeFileSync(path, '{bad');
    await expect(requestPlace(path, req('3'), 0, world)).rejects.toThrow();
    rmSync(path);
    await expect(requestPlace(path, req('3'), 0, world)).rejects.toThrow();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
