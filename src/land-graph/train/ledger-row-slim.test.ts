import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runLandTrain, type RunLandTrainOptions } from './body.js';
import { livePaths, livePorts } from './live.js';
import { parseLandTrainPolicy } from './plan.js';

test('one run records a header and folds 100 identical state observations without changing the legacy ledger', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-ledger-slim-'));
  try {
    const paths = { ...livePaths(), stateRoot: root, ledgerFile: join(root, 'land-graph', 'train.jsonl') };
    const policy = parseLandTrainPolicy(readFileSync(resolve('graphs/policies/land-train.yaml'), 'utf8'));
    const ports = livePorts(policy, paths, () => {});
    const runGraph = (async (_path: unknown, options: any) => {
      const intake = options.deps.inProcessHandlers['land-train-intake'];
      for (let i = 0; i < 100; i++) await intake();
      return { status: 'done', path: [], runId: 'test' };
    }) as unknown as RunLandTrainOptions['runGraph'];
    await runLandTrain([], ports, policy, { root, runGraph });
    const legacy = readFileSync(paths.ledgerFile, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(legacy.filter(row => row.event === 'train.intake')).toHaveLength(100);
    const slimPath = join(root, 'land-graph', 'train.slim.jsonl');
    expect(existsSync(slimPath)).toBe(true);
    const slim = readFileSync(slimPath, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const headers = slim.filter(row => row.event === 'train.run-header');
    expect(headers).toHaveLength(1);
    expect(headers[0].rev).toBe(ports.codeRevision!());
    expect(slim.filter(row => row.event === 'train.intake').map(row => [row.prs, row.seen, row.ledgerRun])).toEqual([[[], 100, headers[0].ledgerRun]]);
    expect(legacy.every(row => row.event === 'train.intake' && Array.isArray(row.prs) && row.prs.length === 0 && typeof row.at === 'string')).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('state changes and separate runs keep their own rows and original run values', () => {
  const root = mkdtempSync(join(tmpdir(), 'train-ledger-slim-'));
  try {
    const paths = { ...livePaths(), stateRoot: root, ledgerFile: join(root, 'land-graph', 'train.jsonl') };
    const policy = parseLandTrainPolicy(readFileSync(resolve('graphs/policies/land-train.yaml'), 'utf8'));
    const ports = livePorts(policy, paths, () => {});
    const first = ports.slimLedgerRun!();
    first.record({ event: 'train.check', run: 'original', state: 'waiting' });
    first.record({ event: 'train.check', run: 'original', state: 'waiting' });
    first.record({ event: 'train.check', run: 'original', state: 'ready' });
    first.record({ event: 'train.check', run: 'original', state: 'waiting' });
    first.finish();
    const second = ports.slimLedgerRun!();
    second.record({ event: 'train.check', run: 'original', state: 'waiting' });
    second.finish();
    const rows = readFileSync(join(root, 'land-graph', 'train.slim.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const headers = rows.filter(row => row.event === 'train.run-header');
    const states = rows.filter(row => row.event === 'train.check');
    expect(headers).toHaveLength(2);
    expect(headers[0].ledgerRun).not.toBe(headers[1].ledgerRun);
    expect(states.map(row => [row.state, row.seen, row.run])).toEqual([
      ['waiting', 2, 'original'], ['ready', 1, 'original'], ['waiting', 1, 'original'], ['waiting', 1, 'original'],
    ]);
    expect(states.map(row => row.ledgerRun)).toEqual([headers[0].ledgerRun, headers[0].ledgerRun, headers[0].ledgerRun, headers[1].ledgerRun]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a compact ledger write error does not block legacy events', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-ledger-slim-'));
  try {
    const paths = { ...livePaths(), stateRoot: root, ledgerFile: join(root, 'land-graph', 'train.jsonl') };
    const policy = parseLandTrainPolicy(readFileSync(resolve('graphs/policies/land-train.yaml'), 'utf8'));
    const logs: string[] = [];
    const ports = livePorts(policy, paths, line => logs.push(line));
    mkdirSync(join(root, 'land-graph', 'train.slim.jsonl'));
    const runGraph = (async (_path: unknown, options: any) => {
      await options.deps.inProcessHandlers['land-train-intake']();
      return { status: 'done', path: [], runId: 'test' };
    }) as unknown as RunLandTrainOptions['runGraph'];
    const result = await runLandTrain([], ports, policy, { root, runGraph });
    expect(result.status).toBe('done');
    expect(JSON.parse(readFileSync(paths.ledgerFile, 'utf8').trim()).event).toBe('train.intake');
    expect(logs.some(line => line.startsWith('LAND_TRAIN slim ledger not written:'))).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the real train graph writes one revision header for an empty run', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-ledger-slim-'));
  try {
    const paths = { ...livePaths(), stateRoot: root, ledgerFile: join(root, 'land-graph', 'train.jsonl') };
    const policy = parseLandTrainPolicy(readFileSync(resolve('graphs/policies/land-train.yaml'), 'utf8'));
    const live = livePorts(policy, paths, () => {});
    const ports = {
      main: async () => 'main',
      build: async () => ({ commit: null, merged: [], conflicts: [] }),
      check: async () => ({ verdict: 'green' as const, detail: 'green' }),
      land: async () => ({ landed: false, detail: 'unused' }),
      now: () => 0,
      ledger: live.ledger,
      slimLedgerRun: live.slimLedgerRun,
    };
    const result = await runLandTrain([], ports, policy, { root: join(root, 'graph') });
    const rows = readFileSync(join(root, 'land-graph', 'train.slim.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(result.status).toBe('done');
    expect(rows.filter(row => row.event === 'train.run-header')).toHaveLength(1);
    expect(rows.filter(row => row.event === 'train.intake')).toHaveLength(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('class-based ports retain prototype methods and their original receiver', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-class-ports-'));
  try {
    const policy = parseLandTrainPolicy(readFileSync(resolve('graphs/policies/land-train.yaml'), 'utf8'));
    class Ports {
      #events: Record<string, unknown>[] = [];
      #compact: Record<string, unknown>[] = [];
      finished = false;
      async main() { return 'main'; }
      async build() { return { commit: null, merged: [], conflicts: [] }; }
      async check() { return { verdict: 'green' as const, detail: 'green' }; }
      async land() { return { landed: false, detail: 'unused' }; }
      now() { return this.#events.length; }
      ledger(event: Record<string, unknown>) { this.#events.push(event); }
      slimLedgerRun() {
        return { record: (event: Record<string, unknown>) => this.#compact.push(event), finish: () => { this.finished = true; } };
      }
      events() { return this.#events; }
      compact() { return this.#compact; }
    }
    const ports = new Ports();
    const result = await runLandTrain([], ports, policy, { root });
    expect(result.status).toBe('done');
    expect(ports.events().some(event => event.event === 'train.intake')).toBe(true);
    expect(ports.compact()).toEqual(ports.events());
    expect(ports.finished).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the last state is flushed even when the graph throws', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-ledger-error-'));
  try {
    const paths = { ...livePaths(), stateRoot: root, ledgerFile: join(root, 'land-graph', 'train.jsonl') };
    const policy = parseLandTrainPolicy(readFileSync(resolve('graphs/policies/land-train.yaml'), 'utf8'));
    const ports = livePorts(policy, paths, () => {});
    const runGraph = (async (_path: unknown, options: any) => {
      await options.deps.inProcessHandlers['land-train-intake']();
      await options.deps.inProcessHandlers['land-train-intake']();
      throw new Error('graph failure');
    }) as unknown as RunLandTrainOptions['runGraph'];
    await expect(runLandTrain([], ports, policy, { root, runGraph })).rejects.toThrow('graph failure');
    const rows = readFileSync(join(root, 'land-graph', 'train.slim.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(rows.map(row => [row.event, row.seen])).toEqual([['train.run-header', undefined], ['train.intake', 2]]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// #44447 review: the legacy rows are identical with and without the slim run — whole rows, not counts (time fields normalized)
test('legacy ledger rows are identical with the slim ledger on and off (dual-write stage changes nothing old)', async () => {
  const policy = parseLandTrainPolicy(readFileSync(resolve('graphs/policies/land-train.yaml'), 'utf8'));
  const runOnce = async (slimOn: boolean): Promise<Record<string, unknown>[]> => {
    const root = mkdtempSync(join(tmpdir(), 'train-ledger-parity-'));
    try {
      const paths = { ...livePaths(), stateRoot: root, ledgerFile: join(root, 'land-graph', 'train.jsonl') };
      const live = livePorts(policy, paths, () => {});
      const ports = slimOn ? live : new Proxy(live, { get: (t, k) => (k === 'slimLedgerRun' ? undefined : Reflect.get(t, k, t)) });
      const runGraph = (async (_path: unknown, options: any) => {
        const intake = options.deps.inProcessHandlers['land-train-intake'];
        for (let i = 0; i < 5; i++) await intake();
        return { status: 'done', path: [], runId: 'test' };
      }) as unknown as RunLandTrainOptions['runGraph'];
      await runLandTrain([], ports, policy, { root, runGraph });
      expect(existsSync(join(root, 'land-graph', 'train.slim.jsonl'))).toBe(slimOn);
      const norm = (v: unknown): unknown => Array.isArray(v) ? v.map(norm) : v && typeof v === 'object'
        ? Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, /(^at$|At$|Ms$|^ms$)/.test(k) ? '<t>' : norm(x)])) : v;
      return readFileSync(paths.ledgerFile, 'utf8').trim().split('\n').map(line => norm(JSON.parse(line)) as Record<string, unknown>);
    } finally { rmSync(root, { recursive: true, force: true }); }
  };
  const off = await runOnce(false);
  expect(off.map(row => row.event)).toContain('train.intake');
  expect(await runOnce(true)).toEqual(off);
});

test('an unwritable slim ledger logs once per run and keeps every legacy row', () => {
  const root = mkdtempSync(join(tmpdir(), 'train-ledger-unwritable-'));
  try {
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    mkdirSync(join(root, 'land-graph', 'train.slim.jsonl')); // a directory where the file should be → every append fails
    const paths = { ...livePaths(), stateRoot: root, ledgerFile: join(root, 'land-graph', 'train.jsonl') };
    const policy = parseLandTrainPolicy(readFileSync(resolve('graphs/policies/land-train.yaml'), 'utf8'));
    const lines: string[] = [];
    const ports = livePorts(policy, paths, (line: string) => { lines.push(line); });
    const run = ports.slimLedgerRun!();
    for (const state of ['a', 'b', 'c']) { ports.ledger({ event: 'train.check', state }); run.record({ event: 'train.check', state }); }
    run.finish();
    expect(lines.filter(l => l.includes('slim ledger not written'))).toHaveLength(1);
    expect(readFileSync(paths.ledgerFile, 'utf8').trim().split('\n').map(l => JSON.parse(l).state)).toEqual(['a', 'b', 'c']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
