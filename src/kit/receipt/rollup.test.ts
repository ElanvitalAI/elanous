import { readGraphFile } from '../../graph-v2/graph-document.js';
import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { parse } from 'yaml';
import { listTriggers, openTriggerRegistry, readTriggerDecl } from '../../loops/trigger-registry.js';
import { dispatchGraphTriggerRun } from '../../loops/graph-trigger-dispatch.js';
import { liveRegisterSupervised, liveSupervisedGraphs } from '../supervised-graphs/index.js';
import { fileMemory } from '../../judge-butler/memory.js';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR } from '../../guardian-agent/body.js';
import { runResidentPulse } from '../../guardian-agent/pulse.js';
import { landHome } from '../../land-graph/land-graph.js';
import { appendReceiptRow, readReceiptRows } from './index.js';
import { defaultReceiptLedgerPolicy, rollupReceiptLedger } from './rollup.js';

test('archives old UTC days without losing raw lines and resumes after archive before summary', () => {
  const root = mkdtempSync(join(tmpdir(), 'receipt-rollup-'));
  try {
    const file = join(root, 'receipts.jsonl');
    const old = '{"at":"2026-11-01T02:00:00Z", "kind":"land", "pr":12}';
    const old2 = '{"at":"2026-11-01T03:00:00Z","kind":"judgment","pr":12,"status":"PASS"}';
    const recent = '{"at":"2026-12-09T00:00:00Z","kind":"land","pr":13}';
    writeFileSync(file, `${old}\n${old2}\n${recent}\n`);
    const now = new Date('2026-12-10T00:00:00Z');
    expect(() => rollupReceiptLedger(file, { now, afterArchive: () => { throw new Error('crash'); } })).toThrow('crash');
    const archive = `${file}.d/20261101.jsonl.gz`;
    expect(gunzipSync(readFileSync(archive)).toString()).toBe(`${old}\n${old2}\n`);
    expect(readFileSync(file, 'utf8')).toBe(`${old}\n${old2}\n${recent}\n`);
    expect(rollupReceiptLedger(file, { now })).toEqual({ days: 1, rows: 2 });
    rollupReceiptLedger(file, { now });
    expect(gunzipSync(readFileSync(archive)).toString()).toBe(`${old}\n${old2}\n`);
    const rows = readReceiptRows<{ kind: string; count?: number; prs?: Record<string, { count: number; latest: { status?: string } }> }>(file);
    expect(rows.filter(row => row.kind === 'ledger.rollup.summary')).toHaveLength(1);
    const summary = rows.find(row => row.kind === 'ledger.rollup.summary');
    expect(summary?.count).toBe(2);
    expect(summary?.prs?.['12']).toEqual({ count: 2, latest: JSON.parse(old2) });
    expect(readFileSync(file, 'utf8').startsWith(`${old}\n${old2}\n${recent}\n`)).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('archives separate UTC days according to the configured retention', () => {
  const root = mkdtempSync(join(tmpdir(), 'receipt-rollup-days-'));
  try {
    const file = join(root, 'receipts.jsonl');
    const policyPath = join(root, 'policy.yaml');
    const first = '{"at":"2026-12-01T23:00:00Z","kind":"land","pr":1}';
    const second = '{"at":"2026-12-02T01:00:00Z","kind":"land","pr":2}';
    const recent = '{"at":"2026-12-09T00:00:00Z","kind":"land","pr":3}';
    const raw = `${first}\n${second}\n${recent}\n`;
    writeFileSync(file, raw);
    writeFileSync(policyPath, 'retention_days: 2\n');
    expect(rollupReceiptLedger(file, { now: new Date('2026-12-10T00:00:00Z'), policyPath })).toEqual({ days: 2, rows: 2 });
    expect(gunzipSync(readFileSync(`${file}.d/20261201.jsonl.gz`)).toString()).toBe(`${first}\n`);
    expect(gunzipSync(readFileSync(`${file}.d/20261202.jsonl.gz`)).toString()).toBe(`${second}\n`);
    expect(readFileSync(file, 'utf8').startsWith(raw)).toBe(true);
    expect(readReceiptRows<{ kind: string; day: string }>(file).filter(row => row.kind === 'ledger.rollup.summary').map(row => row.day)).toEqual(['2026-12-01', '2026-12-02']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('strict retention cutoff grows a partial day before finalizing its only summary', () => {
  const root = mkdtempSync(join(tmpdir(), 'receipt-rollup-boundary-'));
  try {
    const file = join(root, 'receipts.jsonl');
    const before = '{"at":"2026-12-03T11:59:59.999Z","kind":"land","pr":1}';
    const boundary = '{"at":"2026-12-03T12:00:00.000Z","kind":"land","pr":1}';
    writeFileSync(file, `${before}\n${boundary}\n`);
    const archive = `${file}.d/20261203.jsonl.gz`;
    rollupReceiptLedger(file, { now: new Date('2026-12-10T12:00:00Z') });
    expect(gunzipSync(readFileSync(archive)).toString()).toBe(`${before}\n`);
    expect(readReceiptRows<{ kind: string }>(file).filter(row => row.kind === 'ledger.rollup.summary')).toHaveLength(0);
    rollupReceiptLedger(file, { now: new Date('2026-12-11T00:00:00Z') });
    expect(gunzipSync(readFileSync(archive)).toString()).toBe(`${before}\n${boundary}\n`);
    const summaries = readReceiptRows<{ kind: string; count: number }>(file).filter(row => row.kind === 'ledger.rollup.summary');
    expect(summaries).toHaveLength(1);
    expect(summaries[0]?.count).toBe(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('out-of-order partial day expands safely across retention boundary', () => {
  const root = mkdtempSync(join(tmpdir(), 'receipt-rollup-unordered-'));
  try {
    const file = join(root, 'receipts.jsonl');
    const noon = '{"at":"2026-12-03T12:00:00Z","kind":"land","pr":1}';
    const eleven = '{"at":"2026-12-03T11:00:00Z","kind":"land","pr":2}';
    const later = '{"at":"2026-12-04T01:00:00Z","kind":"land","pr":3}';
    const raw = `${noon}\n${eleven}\n${later}\n`;
    writeFileSync(file, raw);
    const archive = `${file}.d/20261203.jsonl.gz`;
    rollupReceiptLedger(file, { now: new Date('2026-12-10T12:00:00Z') });
    expect(gunzipSync(readFileSync(archive)).toString()).toBe(`${eleven}\n`);
    expect(readFileSync(file, 'utf8')).toBe(raw);
    const now = new Date('2026-12-11T02:00:00Z');
    rollupReceiptLedger(file, { now: new Date('2026-12-11T00:00:00Z') });
    expect(gunzipSync(readFileSync(archive)).toString()).toBe(`${noon}\n${eleven}\n`);
    rollupReceiptLedger(file, { now });
    expect(gunzipSync(readFileSync(`${file}.d/20261204.jsonl.gz`)).toString()).toBe(`${later}\n`);
    const after = readFileSync(file, 'utf8');
    expect(after.startsWith(raw)).toBe(true);
    rollupReceiptLedger(file, { now });
    expect(readFileSync(file, 'utf8')).toBe(after);
    expect(gunzipSync(readFileSync(archive)).toString()).toBe(`${noon}\n${eleven}\n`);
    const summaries = readReceiptRows<{ kind: string; day: string; count: number; sha256: string }>(file).filter(row => row.kind === 'ledger.rollup.summary');
    expect(summaries.filter(row => row.day === '2026-12-03')).toHaveLength(1);
    expect(summaries.find(row => row.day === '2026-12-03')).toMatchObject({ count: 2, sha256: createHash('sha256').update(`${noon}\n${eleven}\n`).digest('hex') });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('scheduled trigger dispatch reaches the receipt ledger in its state root', async () => {
  const root = mkdtempSync(join(tmpdir(), 'receipt-scheduled-'));
  try {
    const file = join(landHome(root), 'receipts.jsonl');
    const row = { at: '2020-01-01T00:00:00Z', kind: 'land', pr: 42 };
    const { appendReceiptRow } = await import('./index.js');
    appendReceiptRow(file, row);
    const result = await dispatchGraphTriggerRun({
      graphId: 'receipt-ledger-rollup', graphPath: join(process.cwd(), 'graphs/triggers/receipt-ledger-rollup.yaml'),
      triggerId: 'cron:receipt-ledger-rollup', dedupeKey: '2026-12-10',
    }, { registryRoot: root, stateRoot: root, graphRunOptions: { quiet: true } });
    expect(result.claimed).toBe(true);
    expect(result.state?.status).toBe('done');
    expect(gunzipSync(readFileSync(`${file}.d/20200101.jsonl.gz`)).toString()).toBe(`${JSON.stringify(row)}\n`);
    expect(readReceiptRows<{ kind: string }>(file).filter(r => r.kind === 'ledger.rollup.summary')).toHaveLength(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('guardian pulse discovers and registers the rollup trigger', () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'receipt-guardian-'));
  try {
    const now = new Date('2026-12-10T00:00:00Z');
    const memory = fileMemory(stateRoot, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
    const ports = { memory, kill: () => ({ killed: [], skipped: [] }), writeRoute: () => {}, post: () => 1, audit: () => {} };
    runResidentPulse({
      stateRoot, now, memory, probes: () => [], fuelSnapshot: () => null, credentials: () => [], scanSecrets: () => [],
      refreshFuel: () => {}, supervisors: () => [], post: () => 1, beat: () => {},
      heavy: () => ({ view: { now, probes: [], procs: new Map(), registry: new Map(), ready: null, hands: null }, ports, close: () => {} }),
      supervisedGraphs: sup => liveSupervisedGraphs(process.cwd(), stateRoot, sup),
      registerGraph: file => liveRegisterSupervised(process.cwd(), stateRoot, file),
    });
    const db = openTriggerRegistry(stateRoot);
    try { expect(listTriggers(db).find(row => row.graphId === 'receipt-ledger-rollup')?.stage).toBe('live'); }
    finally { db.close(); }
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});

test('daily registered graph uses policy schedule and the non-shadow product receipt handler', () => {
  const root = process.cwd();
  expect(join(landHome(root), 'receipts.jsonl')).toBe(join(root, 'land-graph', 'receipts.jsonl'));
  const decl = readTriggerDecl('graphs/triggers/receipt-ledger-rollup.yaml', root);
  const policy = parse(readFileSync(defaultReceiptLedgerPolicy, 'utf8')) as { rollup_cron: string };
  expect(decl.cron).toBe(policy.rollup_cron);
  expect(decl.supervisor).toBe('guardian');
  expect(decl.cutoverAfter).toBe(0);
  const temp = mkdtempSync(join(tmpdir(), 'receipt-trigger-'));
  try {
    expect(liveRegisterSupervised(root, temp, 'graphs/triggers/receipt-ledger-rollup.yaml').ok).toBe(true);
    const db = openTriggerRegistry(temp);
    try { expect(listTriggers(db).find(row => row.graphId === decl.graphId)?.stage).toBe('live'); }
    finally { db.close(); }
  } finally { rmSync(temp, { recursive: true, force: true }); }
  const guardian = parse(readFileSync(join(root, 'graphs/loop-agents/guardian/agent.yaml'), 'utf8'));
  expect(guardian.supervises).toContainEqual({ graph: 'receipt-ledger-rollup', kpis: [] });
  const graph = readGraphFile(join(root, 'graphs/triggers/receipt-ledger-rollup.yaml'));
  expect(graph.nodes[0]).toMatchObject({ kind: 'kit:receipt', input: { action: 'rollup' } });
});

test('updates a summarized day after late appends and resumes without duplicate summaries', () => {
  const root = mkdtempSync(join(tmpdir(), 'receipt-rollup-late-'));
  try {
    const file = join(root, 'receipts.jsonl');
    const now = new Date('2026-12-10T00:00:00Z');
    const first = { at: '2026-11-01T02:00:00Z', kind: 'land', pr: 1 };
    const late = { at: '2026-11-01T01:00:00Z', kind: 'land', pr: 2 };
    const other = { at: '2026-11-02T01:00:00Z', kind: 'land', pr: 3 };
    appendReceiptRow(file, first);
    rollupReceiptLedger(file, { now });
    appendReceiptRow(file, late);
    appendReceiptRow(file, other);
    const before = readFileSync(file, 'utf8');
    expect(() => rollupReceiptLedger(file, { now, afterArchive: () => { throw new Error('interrupted'); } })).toThrow('interrupted');
    expect(rollupReceiptLedger(file, { now })).toEqual({ days: 2, rows: 3 });
    const after = readFileSync(file, 'utf8');
    expect(after.startsWith(before)).toBe(true);
    const summaries = readReceiptRows<{ kind: string; day: string; count: number; sha256: string }>(file).filter(row => row.kind === 'ledger.rollup.summary');
    expect(summaries.filter(row => row.day === '2026-11-01')).toHaveLength(2);
    expect(summaries.filter(row => row.day === '2026-11-02')).toHaveLength(1);
    for (const [day, expected] of [['2026-11-01', [first, late]], ['2026-11-02', [other]]] as const) {
      const content = expected.map(row => JSON.stringify(row)).join('\n') + '\n';
      expect(gunzipSync(readFileSync(`${file}.d/${day.replaceAll('-', '')}.jsonl.gz`)).toString()).toBe(content);
      const summary = summaries.filter(row => row.day === day).at(-1);
      expect(summary?.count).toBe(expected.length);
      expect(summary?.sha256).toBe(createHash('sha256').update(content).digest('hex'));
    }
    rollupReceiptLedger(file, { now });
    expect(readFileSync(file, 'utf8')).toBe(after);
  } finally { rmSync(root, { recursive: true, force: true }); }
});


test('rejects archive rows with altered order or duplicate multiplicity', () => {
  const root = mkdtempSync(join(tmpdir(), 'receipt-rollup-subsequence-'));
  try {
    const file = join(root, 'receipts.jsonl');
    const first = '{"at":"2026-12-03T11:00:00Z","kind":"first"}';
    const second = '{"at":"2026-12-03T11:01:00Z","kind":"second"}';
    const raw = `${first}\n${second}\n`;
    writeFileSync(file, raw);
    const now = new Date('2026-12-10T12:00:00Z');
    rollupReceiptLedger(file, { now });
    const archive = `${file}.d/20261203.jsonl.gz`;
    for (const bad of [`${second}\n${first}\n`, `${first}\n${first}\n`]) {
      writeFileSync(archive, gzipSync(bad));
      expect(() => rollupReceiptLedger(file, { now })).toThrow('receipt archive corrupted: 2026-12-03');
      expect(gunzipSync(readFileSync(archive)).toString()).toBe(bad);
      expect(readFileSync(file, 'utf8')).toBe(raw);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('rejects a corrupted archive instead of treating it as a late append', () => {
  const root = mkdtempSync(join(tmpdir(), 'receipt-rollup-corrupt-'));
  try {
    const file = join(root, 'receipts.jsonl');
    const now = new Date('2026-12-10T00:00:00Z');
    appendReceiptRow(file, { at: '2026-11-01T00:00:00Z', kind: 'land' });
    rollupReceiptLedger(file, { now });
    const archive = `${file}.d/20261101.jsonl.gz`;
    writeFileSync(archive, gzipSync('corrupted\n'));
    const raw = readFileSync(file, 'utf8');
    expect(() => rollupReceiptLedger(file, { now })).toThrow('receipt archive corrupted: 2026-11-01');
    expect(readFileSync(file, 'utf8')).toBe(raw);
    expect(gunzipSync(readFileSync(archive)).toString()).toBe('corrupted\n');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('rejects a pre-summary archive that lost an earlier row and leaves ledger and archive unchanged', () => {
  // review #44085 r1: a subsequence check took «first row lost» for a normal out-of-order expansion and overwrote the archive
  {
    const root = mkdtempSync(join(tmpdir(), 'receipt-rollup-lost-'));
    try {
      const file = join(root, 'receipts.jsonl');
      const a = '{"at":"2026-12-03T11:00:00Z","kind":"land","pr":21}';
      const b = '{"at":"2026-12-03T11:01:00Z","kind":"land","pr":22}';
      const raw = `${a}\n${b}\n`;
      writeFileSync(file, raw);
      const now = new Date('2026-12-10T12:00:00Z');
      // archived but crashed before the summary — the archive is the only record of the earlier run
      expect(() => rollupReceiptLedger(file, { now, afterArchive: () => { throw new Error('crash'); } })).toThrow('crash');
      const archive = `${file}.d/20261203.jsonl.gz`;
      const tampered = gzipSync(`${b}\n`);
      writeFileSync(archive, tampered);
      expect(() => rollupReceiptLedger(file, { now })).toThrow('receipt archive corrupted: 2026-12-03');
      expect(readFileSync(file, 'utf8')).toBe(raw);
      expect(Buffer.compare(readFileSync(archive), tampered)).toBe(0);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});

test('a corrupted later day stops the run before an earlier day is written', () => {
  const root = mkdtempSync(join(tmpdir(), 'receipt-rollup-atomic-'));
  try {
    const file = join(root, 'receipts.jsonl');
    const d1 = '{"at":"2026-12-01T10:00:00Z","kind":"land","pr":31}';
    const d2a = '{"at":"2026-12-02T10:00:00Z","kind":"land","pr":32}';
    const d2b = '{"at":"2026-12-02T10:01:00Z","kind":"land","pr":33}';
    const raw = `${d1}\n${d2a}\n${d2b}\n`;
    writeFileSync(file, raw);
    const dir = `${file}.d`;
    mkdirSync(dir, { recursive: true });
    const tampered = gzipSync(`${d2b}\n`);
    writeFileSync(`${dir}/20261202.jsonl.gz`, tampered);
    expect(() => rollupReceiptLedger(file, { now: new Date('2026-12-10T12:00:00Z') })).toThrow('receipt archive corrupted: 2026-12-02');
    expect(readFileSync(file, 'utf8')).toBe(raw);
    expect(existsSync(`${dir}/20261201.jsonl.gz`)).toBe(false);
    expect(Buffer.compare(readFileSync(`${dir}/20261202.jsonl.gz`), tampered)).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
