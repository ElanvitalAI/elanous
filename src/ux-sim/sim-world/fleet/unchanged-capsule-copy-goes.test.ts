import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkCapsuleCleanup } from './unchanged-capsule-copy-goes.js';
test('regular cleanup retains changes and removes an unchanged capsule', () => {
  const root = mkdtempSync(join(tmpdir(), 'capsule-clean-scene-'));
  try { expect(checkCapsuleCleanup(root)).toEqual([]); } finally { rmSync(root, { recursive: true, force: true }); }
});

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Database } from 'bun:sqlite';
import { openWorkspaceStore } from '../../../worker/capsule-workspace-store.js';
import { sweepWorkspaceGc } from '../../../worker/capsule-workspace-gc.js';

const policy = { yellow: 0, red: 0, grace: 1, ttl: 1, quota: 1, evictionOrder: ['snapshot', 'harvested', 'autopsy'] };
function fixture(root: string) {
  const repo = join(root, 'repo'), pads = join(root, 'pads'), state = join(root, 'state'), path = join(pads, 'copy');
  mkdirSync(repo); mkdirSync(pads); mkdirSync(join(path, 'upper'), { recursive: true });
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q'); git('config', 'user.name', 'Sim'); git('config', 'user.email', 'sim@example.invalid');
  writeFileSync(join(repo, 'base'), 'base'); git('add', '.'); git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD'), store = openWorkspaceStore(state);
  store.register(path, repo, 'capsule-ws', base);
  store.port.put({ ...store.port.row!(path)!, pid: undefined, ownerAlive: false, state: 'dead', changedAt: 0, upper: join(path, 'upper'), lower: repo } as never);
  return { repo, state, path, store };
}
function removals(state: string, path: string): number {
  const db = new Database(join(state, 'capsule-ws', 'ledger.sqlite'), { readonly: true });
  try { return db.query("SELECT kind FROM events WHERE path=? AND kind='removed'").all(path).length; } finally { db.close(); }
}
test('interrupted removal retains its row and retry records one removal', () => {
  const root = mkdtempSync(join(tmpdir(), 'capsule-retry-'));
  try {
    const { state, path, store } = fixture(root);
    try {
      const remove = store.port.remove;
      store.port.remove = () => { rmSync(path, { recursive: true }); throw Error('interrupted after filesystem removal'); };
      expect(sweepWorkspaceGc(store.port, policy, 10000).refusals).toBe(1);
      expect(existsSync(path)).toBe(false); expect(store.port.row!(path)).toBeDefined();
      expect(removals(state, path)).toBe(0);
      store.port.remove = remove;
      expect(sweepWorkspaceGc(store.port, policy, 10000).removed).toEqual([path]);
      expect(sweepWorkspaceGc(store.port, policy, 10000).removed).toBeUndefined();
      expect(removals(state, path)).toBe(1);
    } finally { store.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('two processes sweeping the same copy record at most one removal', async () => {
  const root = mkdtempSync(join(tmpdir(), 'capsule-concurrent-'));
  try {
    const { state, path, store } = fixture(root); store.close();
    const storeModule = new URL('../../../worker/capsule-workspace-store.ts', import.meta.url).pathname;
    const gcModule = new URL('../../../worker/capsule-workspace-gc.ts', import.meta.url).pathname;
    const code = `import { openWorkspaceStore } from ${JSON.stringify(storeModule)}; import { sweepWorkspaceGc } from ${JSON.stringify(gcModule)}; const s=openWorkspaceStore(${JSON.stringify(state)}); try { console.log(JSON.stringify(sweepWorkspaceGc(s.port, ${JSON.stringify(policy)}, 10000))); } finally { s.close(); }`;
    const children = [0, 1].map(() => Bun.spawn([process.execPath, '-e', code], { stdout: 'pipe', stderr: 'pipe' }));
    const answers = await Promise.all(children.map(async child => ({ exit: await child.exited, text: await new Response(child.stdout).text(), err: await new Response(child.stderr).text() })));
    expect(answers.map(a => [a.exit, a.err])).toEqual([[0, ''], [0, '']]);
    expect(answers.map(a => JSON.parse(a.text)).flatMap(a => a.removed ?? [])).toEqual([path]);
    expect(existsSync(path)).toBe(false); expect(removals(state, path)).toBe(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('non-promoted dependency output is retained by real garbage collection', () => {
  const root = mkdtempSync(join(tmpdir(), 'capsule-dependency-output-'));
  try {
    const { path, store } = fixture(root);
    try {
      const result = join(path, 'upper', 'nested', 'node_modules', 'result');
      mkdirSync(join(path, 'upper', 'nested', 'node_modules'), { recursive: true });
      writeFileSync(result, 'valuable output');
      expect(sweepWorkspaceGc(store.port, policy, 10000).refusals).toBe(1);
      expect(readFileSync(result, 'utf8')).toBe('valuable output');
      expect(store.port.row!(path)).toBeDefined();
      expect(sweepWorkspaceGc(store.port, policy, 10000).refusals).toBe(1);
      expect(readFileSync(result, 'utf8')).toBe('valuable output');
    } finally { store.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('promoted capsule retains hidden upper dependency output', () => {
  const root = mkdtempSync(join(tmpdir(), 'capsule-promoted-output-'));
  try {
    const { repo, path, store } = fixture(root);
    try {
      const result = join(path, 'upper', 'node_modules', 'result');
      mkdirSync(join(path, 'upper', 'node_modules'), { recursive: true });
      mkdirSync(join(path, 'tree'));
      writeFileSync(result, 'valuable output');
      writeFileSync(join(path, 'tree', 'base'), 'base');
      writeFileSync(join(path, 'view.json'), JSON.stringify({ lower: repo, whiteouts: [], promoted: join(path, 'tree') }));
      expect(sweepWorkspaceGc(store.port, policy, 10000).refusals).toBe(1);
      expect(readFileSync(result, 'utf8')).toBe('valuable output');
    } finally { store.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('unknown owner, unexpired copy and failed salvage are retained', () => {
  const root = mkdtempSync(join(tmpdir(), 'capsule-fail-'));
  try {
    const { path, store } = fixture(root);
    try {
      const row = store.port.row!(path)!;
      store.port.put({ ...row, ownerAlive: null });
      expect(sweepWorkspaceGc(store.port, policy, 10000).removed).toBeUndefined(); expect(existsSync(path)).toBe(true);
      store.port.put({ ...row, expiresAt: 10000 });
      expect(sweepWorkspaceGc(store.port, policy, 10000).removed).toBeUndefined(); expect(existsSync(path)).toBe(true);
      store.port.put(row); store.port.salvage = () => { throw Error('read failed'); };
      expect(sweepWorkspaceGc(store.port, policy, 10000).refusals).toBe(1); expect(existsSync(path)).toBe(true);
    } finally { store.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
