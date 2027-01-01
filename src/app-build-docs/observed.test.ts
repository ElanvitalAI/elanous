import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { writeObservedArchitecture, type RuntimeInventory } from './observed.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const setup = () => {
  const root = mkdtempSync(join(tmpdir(), 'observed-')); roots.push(root);
  mkdirSync(join(root, 'docs'));
  writeFileSync(join(root, 'docs', 'architecture.json'), JSON.stringify({ nodes: [{ id: 'api' }, { id: 'worker' }], edges: [] }));
  return root;
};
const inventory: RuntimeInventory = { state: 'running', nodes: [
  { id: 'api', location: 'local', startedAt: '2026-01-01T00:00:00Z', version: 'v1' },
  { id: 'job', location: 'local', startedAt: '2026-01-01T01:00:00Z', version: 'v2' },
], requests: [{ from: 'api', to: 'job', count: 2 }] };

test('writes the measured inventory, not planned nodes as runtime facts', async () => {
  const root = setup();
  await writeObservedArchitecture(root, async () => inventory);
  const result = JSON.parse(readFileSync(join(root, 'docs', 'architecture.observed.json'), 'utf8'));
  expect(result).toEqual({ nodes: [
    { id: 'api', location: 'local', startedAt: '2026-01-01T00:00:00Z', version: 'v1', seen: 'yes' },
    { id: 'worker', seen: 'no', state: 'missing' },
    { id: 'job', location: 'local', startedAt: '2026-01-01T01:00:00Z', version: 'v2', seen: 'extra' },
  ], edges: [{ from: 'api', to: 'job', count: 2 }] });
});

test('asleep is distinct from missing and failed observations preserve the prior file', async () => {
  const root = setup();
  await writeObservedArchitecture(root, async () => ({ state: 'asleep', nodes: [], requests: [] }));
  const path = join(root, 'docs', 'architecture.observed.json');
  const before = readFileSync(path, 'utf8');
  expect(JSON.parse(before)).toEqual({ nodes: [{ id: 'api', seen: 'no', state: 'asleep' }, { id: 'worker', seen: 'no', state: 'asleep' }], edges: [] });
  await expect(writeObservedArchitecture(root, async () => { throw new Error('unavailable'); })).rejects.toThrow('unavailable');
  expect(readFileSync(path, 'utf8')).toBe(before);
  await expect(writeObservedArchitecture(root, async () => ({ state: 'asleep', nodes: inventory.nodes, requests: [] }))).rejects.toThrow('Invalid asleep inventory');
  expect(readFileSync(path, 'utf8')).toBe(before);
});

test('rejects a linked docs directory without writing outside the app', async () => {
  const root = setup();
  const other = setup();
  rmSync(join(root, 'docs'), { recursive: true });
  symlinkSync(join(other, 'docs'), join(root, 'docs'), 'dir');
  let observed = false;
  await expect(writeObservedArchitecture(root, async () => { observed = true; return inventory; })).rejects.toThrow('Invalid architecture directory');
  expect(observed).toBe(false);
  expect(existsSync(join(other, 'docs', 'architecture.observed.json'))).toBe(false);
});

test('rejects a docs directory swapped while observing', async () => {
  const root = setup();
  const other = setup();
  await expect(writeObservedArchitecture(root, async () => {
    rmSync(join(root, 'docs'), { recursive: true });
    symlinkSync(join(other, 'docs'), join(root, 'docs'), 'dir');
    return inventory;
  })).rejects.toThrow('Architecture directory changed');
  expect(existsSync(join(other, 'docs', 'architecture.observed.json'))).toBe(false);
});

test('rejects a plan changed during observation without overwriting the last result', async () => {
  const root = setup();
  await writeObservedArchitecture(root, async () => inventory);
  const file = join(root, 'docs', 'architecture.observed.json');
  const before = readFileSync(file, 'utf8');
  await expect(writeObservedArchitecture(root, async () => {
    writeFileSync(join(root, 'docs', 'architecture.json'), JSON.stringify({ nodes: [{ id: 'new' }], edges: [] }));
    return inventory;
  })).rejects.toThrow('Architecture changed during observation');
  expect(readFileSync(file, 'utf8')).toBe(before);
});

test('processes refresh atomically and interruption preserves the previous snapshot', async () => {
  const root = setup();
  await writeObservedArchitecture(root, async () => inventory);
  const file = join(root, 'docs', 'architecture.observed.json');
  const moduleUrl = new URL('./observed.ts', import.meta.url).href;
  const script = `import { writeObservedArchitecture } from ${JSON.stringify(moduleUrl)};
    const root = ${JSON.stringify(root)};
    await writeObservedArchitecture(root, async () => ({ state: 'asleep', nodes: [], requests: [] }));`;
  const first = spawn(process.execPath, ['-e', script], { stdio: 'ignore' });
  const second = spawn(process.execPath, ['-e', script], { stdio: 'ignore' });
  const [a, b] = await Promise.all([once(first, 'exit'), once(second, 'exit')]);
  expect(a[0]).toBe(0); expect(b[0]).toBe(0);
  const before = readFileSync(file, 'utf8');
  expect(JSON.parse(before).nodes.map((node: { state: string }) => node.state)).toEqual(['asleep', 'asleep']);
  const stalled = spawn(process.execPath, ['-e', `import { writeObservedArchitecture } from ${JSON.stringify(moduleUrl)};
    await writeObservedArchitecture(${JSON.stringify(root)}, async () => { console.log('observing'); await new Promise(() => { setInterval(() => {}, 1000); }); });`], { stdio: ['ignore', 'pipe', 'ignore'] });
  await once(stalled.stdout!, 'data');
  const exited = once(stalled, 'exit');
  stalled.kill();
  await exited;
  expect(readFileSync(file, 'utf8')).toBe(before);
});

test('concurrent refreshes write complete snapshots and reject invalid metrics', async () => {
  const root = setup();
  await Promise.all([
    writeObservedArchitecture(root, async () => inventory),
    writeObservedArchitecture(root, async () => ({ state: 'asleep', nodes: [], requests: [] })),
  ]);
  const path = join(root, 'docs', 'architecture.observed.json');
  const before = readFileSync(path, 'utf8');
  const result = JSON.parse(before) as { nodes: Array<{ seen: string; state?: string }> };
  expect(['yes,no,extra', 'no,no']).toContain(result.nodes.map(node => node.seen).join(','));
  await expect(writeObservedArchitecture(root, async () => ({ ...inventory, requests: [{ from: 'api', to: 'job', count: -1 }] }))).rejects.toThrow('Invalid request metric');
  expect(readFileSync(path, 'utf8')).toBe(before);
  await expect(writeObservedArchitecture(root, async () => ({ ...inventory, nodes: [{ ...inventory.nodes[0]!, startedAt: '0' }] }))).rejects.toThrow('Invalid runtime node');
  expect(readFileSync(path, 'utf8')).toBe(before);
});
