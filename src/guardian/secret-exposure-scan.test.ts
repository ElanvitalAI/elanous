import { expect, test } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LogStore } from '../mss/logging/log-store.js';
import { listLoops } from '../loops/registry.js';
import { DecisionLedger } from '../decisions/decision-ledger.js';
import { parse } from 'yaml';
import { isLowEntropyIdentifier, loadSecretScanPolicy, scanSecretExposures } from './secret-exposure-scan.js';

const now = new Date('2026-10-03T12:00:00.000Z');
const version = { released: '0.1.0', dev: '0.1.1', codename: 'test' };

// KPI-OWNERS (대표 11-29): graphs/ops/secret-exposure.yaml is deleted — its job lives in the guardian 열쇠지기(keys) sub
// (graphs/loop-agents/guardian/agent.yaml absorbs: secret-exposure). The scan command stays runnable by its recipe.
test('the scan recipe stays one shadow command (the daily graph was absorbed by guardian/keys)', () => {
  const recipes = parse(readFileSync('graphs/ops/recipes.yaml', 'utf8'));
  expect(recipes['secret-exposure-scan'].command).toContain('src/kit/guard/secret-exposure-scan.ts');
  expect(recipes['secret-exposure-scan'].command).not.toContain('--publish');
  expect(listLoops({ root: process.cwd(), stateRoot: process.cwd() + '/.elanous-test', schedules: [] }).find(e => e.id === 'secret-exposure')).toBeUndefined();
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'secret-scan-'));
  const logs = new LogStore(join(root, 'logs', 'logs.db'));
  const decisions = new DecisionLedger({ stateDir: root, now: () => now, resolveVersion: () => version });
  const deps = { logs, decisions, context: () => [], now: () => now, stateRoot: root };
  return { root, logs, decisions, deps, close: () => { logs.close(); rmSync(root, { recursive: true, force: true }); } };
}

test('fake log token yields only store/row ID/kind/prefix/length; shadow writes nothing and publish deduplicates', () => {
  const f = fixture();
  try {
    const token = 'ghp_' + 'S'.repeat(28);
    f.logs.insertBatch([{ rec: { ts: now.toISOString(), category: 'fixture', event: 'candidate', data: { token } }, surface: 'nexus' }]);
    const id = String(f.logs.queryAll()[0]!.id);
    const shadow = scanSecretExposures({}, f.deps);
    expect(shadow).toEqual({ mode: 'shadow', candidates: [{ store: 'logs', rowId: id, kind: 'token-prefix', prefix: 'ghp_', length: token.length }], raised: 0 });
    expect(f.decisions.list({ status: 'all' })).toHaveLength(0);
    expect(JSON.stringify(shadow)).not.toContain(token);
    expect(scanSecretExposures({}, { decisions: f.decisions, context: f.deps.context, now: f.deps.now, stateRoot: f.root })).toEqual(shadow);
    const published = scanSecretExposures({ publish: true }, f.deps);
    expect(published.raised).toBe(1);
    expect(scanSecretExposures({ publish: true }, f.deps).raised).toBe(0);
    const card = f.decisions.list({ status: 'all' })[0]!;
    expect(card.category).toBe('secret');
    expect(card.refs).toEqual([`secret-exposure:logs:${id}:token-prefix`]);
    expect(JSON.stringify(card)).not.toContain(token);
    expect(readFileSync(f.decisions.path, 'utf8')).not.toContain(token);
  } finally { f.close(); }
});

test('key-shaped assignments and bearer headers expose only the captured credential', () => {
  const f = fixture();
  try {
    f.logs.insertBatch([{ rec: { ts: now.toISOString(), category: 'fixture', event: 'headers',
      data: { api_key: 'ABCD' + 'y'.repeat(20), authorization: 'Bearer ' + 'WXYZ' + 'x'.repeat(20) } }, surface: 'nexus' }]);
    const found = scanSecretExposures({}, f.deps).candidates;
    expect(found.map(({ kind, prefix, length }) => ({ kind, prefix, length }))).toEqual([
      { kind: 'bearer', prefix: 'WXYZ', length: 24 }, { kind: 'key', prefix: 'ABCD', length: 24 },
    ]);
    expect(JSON.stringify(found)).not.toContain('WXYZ' + 'x'.repeat(20));
    expect(JSON.stringify(found)).not.toContain('ABCD' + 'y'.repeat(20));
  } finally { f.close(); }
});

test('clean and out-of-window logs yield zero candidates; other ledgers scan without copying secret values', () => {
  const f = fixture();
  try {
    f.logs.insertBatch([
      { rec: { ts: now.toISOString(), category: 'fixture', event: 'clean', data: { message: 'all good' } }, surface: 'nexus' },
      { rec: { ts: new Date(now.getTime() - 86_400_001).toISOString(), category: 'fixture', event: 'old', data: { token: 'ghp_' + 'Z'.repeat(30) } }, surface: 'nexus' },
    ]);
    expect(scanSecretExposures({}, f.deps).candidates).toEqual([]);
    const entry = { id: 'D-20261003-01', title: 'Bearer ' + 'a'.repeat(20), category: 'other', scqa: { s: 'source', c: 'issue' },
      options: [], recommendation: { skipped: true, reason: 'review' }, raisedBy: { agent: 'fixture' }, status: 'open', history: [], raisedAt: now.toISOString() };
    mkdirSync(join(f.root, 'decisions'), { recursive: true });
    appendFileSync(f.decisions.path, JSON.stringify({ type: 'raised', entry }) + '\n');
    const context = [{ id: '11111111-1111-4111-8111-111111111111', at: now.toISOString(), text: '-----BEGIN PRIVATE KEY-----', summary: 'clean', kind: 'note',
      refs: { seat: 'OP', recipients: [], all: false, kind: null, slot: null, deadline: null, url: null } }];
    const result = scanSecretExposures({}, { ...f.deps, context: () => context });
    expect(result.candidates).toEqual([
      { store: 'decisions', rowId: entry.id, kind: 'bearer', prefix: 'aaaa', length: 20 },
      { store: 'context', rowId: '11111111-1111-4111-8111-111111111111', kind: 'private-key', prefix: '----', length: 27 },
    ]);
    expect(JSON.stringify(result)).not.toContain('a'.repeat(20));
    expect(JSON.stringify(result)).not.toContain('-----BEGIN PRIVATE KEY-----');
  } finally { f.close(); }
});

// SECRET-SCAN-KEY-FALSE-POSITIVE (0.4.11): intake search terms `token:<word-word-word-word>` raised two false OP security reports.
test('scene: a kebab identifier after token: yields 0 · a real-shaped fake key yields 1 · provider prefixes stay strict', () => {
  const f = fixture();
  try {
    const identifier = 'release-train-land-queue'; // the incident shape: four lowercase words · ~3.4 bit/char · no provider prefix
    f.logs.insertBatch([{ rec: { ts: now.toISOString(), category: 'intake', event: 'search', data: { patterns: [`token:${identifier}`, `token: ${identifier}.`] } }, surface: 'nexus' }]);
    expect(scanSecretExposures({}, f.deps).candidates).toEqual([]);
    expect(isLowEntropyIdentifier(identifier, loadSecretScanPolicy().maxIdentifierEntropy)).toBe(true);
    // hex/UUID chunks mix letters and digits inside a segment — still a key
    expect(isLowEntropyIdentifier('550e8400-e29b-41d4-a716-446655440000', 3.8)).toBe(false);
    const fakeKey = 'Qx7' + 'kP2m'.repeat(4) + 'Zr9tW'; // FAKE fixture, mixed case
    const fakeGh = 'ghp_' + 'T'.repeat(28); // provider prefix: never relaxed
    f.logs.insertBatch([{ rec: { ts: now.toISOString(), category: 'fixture', event: 'leak', data: { note: `token=${fakeKey}` } }, surface: 'nexus' }]);
    const found = scanSecretExposures({}, f.deps).candidates;
    expect(found.map(c => ({ kind: c.kind, prefix: c.prefix }))).toEqual([{ kind: 'key', prefix: 'Qx7k' }]);
    expect(JSON.stringify(found)).not.toContain(fakeKey);
    f.logs.insertBatch([{ rec: { ts: now.toISOString(), category: 'fixture', event: 'gh', data: { note: `token: ${fakeGh}` } }, surface: 'nexus' }]);
    expect(scanSecretExposures({}, f.deps).candidates.filter(c => c.kind === 'token-prefix')).toHaveLength(1);
  } finally { f.close(); }
});

test('scene: a decision card last touched before the window is not scanned (no permanent false positive)', () => {
  const f = fixture();
  try {
    mkdirSync(join(f.root, 'decisions'), { recursive: true });
    const card = (id: string, at: string) => ({ id, title: 'Bearer ' + 'q'.repeat(20), category: 'other', scqa: { s: 's', c: 'c' }, options: [],
      recommendation: { skipped: true, reason: 'r' }, raisedBy: { agent: 'fixture' }, status: 'open', history: [{ type: 'raised', at, by: 'fixture' }], raisedAt: at });
    const old = card('D-20261001-01', new Date(now.getTime() - 86_400_001).toISOString());
    const fresh = card('D-20261003-02', now.toISOString());
    appendFileSync(f.decisions.path, JSON.stringify({ type: 'raised', entry: old }) + '\n' + JSON.stringify({ type: 'raised', entry: fresh }) + '\n');
    expect(scanSecretExposures({}, f.deps).candidates.map(c => c.rowId)).toEqual([fresh.id]);
    // the window is the policy's — widen it and the old card is back in range
    expect(scanSecretExposures({}, { ...f.deps, policy: { windowHours: 72, maxIdentifierEntropy: 3.8 } }).candidates.map(c => c.rowId).sort()).toEqual([old.id, fresh.id].sort());
  } finally { f.close(); }
});
