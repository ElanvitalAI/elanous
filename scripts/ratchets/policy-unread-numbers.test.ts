import { expect, setDefaultTimeout, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  collectCodeTokens,
  findUnreadNumericKeys,
  growth,
  readBaseline,
  ROOT,
  runPolicyUnreadNumbersGate,
  scanRepo,
  shrinkBaseline,
  tokenizeCorpus,
} from './policy-unread-numbers.js';

setDefaultTimeout(60_000);

test('the repo adds no new unread numeric policy values and target policies have 0 unread numbers', () => {
  const scanned = scanRepo(ROOT);
  expect(growth(scanned, readBaseline())).toEqual([]);
  expect(scanned['graphs/policies/guardian-daily-golden.yaml']).toBeUndefined();
  expect(scanned['graphs/policies/hq-maint-event.yaml']).toBeUndefined();
});

test('target policy files have all numeric keys consumed in code', () => {
  const tokens = collectCodeTokens(ROOT);
  const golden = readFileSync(join(ROOT, 'graphs/policies/guardian-daily-golden.yaml'), 'utf8');
  const maint = readFileSync(join(ROOT, 'graphs/policies/hq-maint-event.yaml'), 'utf8');
  expect(findUnreadNumericKeys(golden, tokens)).toEqual([]);
  expect(findUnreadNumericKeys(maint, tokens)).toEqual([]);
});

test('gate fails RED on an unread numeric policy key and turns GREEN when consumed or removed', () => {
  const root = mkdtempSync(join(tmpdir(), 'policy-unread-'));
  try {
    mkdirSync(join(root, 'graphs', 'policies'), { recursive: true });
    mkdirSync(join(root, 'scripts', 'ratchets'), { recursive: true });
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, 'scripts', 'ratchets', 'policy-unread-numbers.baseline.json'), '{}\n');
    writeFileSync(join(root, 'graphs', 'policies', 'sample.yaml'), 'schema: 1\nlimits:\n  max_idle_days: 7\n');
    writeFileSync(join(root, 'src', 'reader.ts'), 'export const ok = true;\n');

    const errs: string[] = [];
    expect(runPolicyUnreadNumbersGate({ cwd: root, log: () => {}, error: (m) => errs.push(m) })).toBe(1);
    expect(errs.join('\n')).toContain('graphs/policies/sample.yaml#limits.max_idle_days');

    // Consuming the key in src/ makes it GREEN
    writeFileSync(join(root, 'src', 'reader.ts'), 'export const read = (p: { max_idle_days: number }) => p.max_idle_days;\n');
    expect(runPolicyUnreadNumbersGate({ cwd: root, log: () => {}, error: () => {} })).toBe(0);

    // Removing the key when unread also makes it GREEN
    writeFileSync(join(root, 'src', 'reader.ts'), 'export const ok = true;\n');
    writeFileSync(join(root, 'graphs', 'policies', 'sample.yaml'), 'schema: 1\nlimits: {}\n');
    expect(runPolicyUnreadNumbersGate({ cwd: root, log: () => {}, error: () => {} })).toBe(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('app production code consumes policy keys but app tests alone do not', () => {
  const root = mkdtempSync(join(tmpdir(), 'policy-unread-app-'));
  try {
    mkdirSync(join(root, 'graphs', 'policies'), { recursive: true });
    mkdirSync(join(root, 'scripts', 'ratchets'), { recursive: true });
    mkdirSync(join(root, 'apps', 'pwa', 'src'), { recursive: true });
    writeFileSync(join(root, 'scripts', 'ratchets', 'policy-unread-numbers.baseline.json'), '{}\n');
    writeFileSync(join(root, 'graphs', 'policies', 'sample.yaml'), 'page:\n  approval_max_age_hours: 24\n');
    writeFileSync(join(root, 'apps', 'pwa', 'src', 'reader.test.ts'), 'const approval_max_age_hours = 24;\n');
    expect(runPolicyUnreadNumbersGate({ cwd: root, log: () => {}, error: () => {} })).toBe(1);
    writeFileSync(join(root, 'apps', 'pwa', 'src', 'reader.ts'), 'export const read = (p: { approval_max_age_hours: number }) => p.approval_max_age_hours;\n');
    expect(runPolicyUnreadNumbersGate({ cwd: root, log: () => {}, error: () => {} })).toBe(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('shrinkBaseline only ever shrinks existing baseline entries', () => {
  const now = { 'graphs/policies/a.yaml': ['x.one', 'x.two'], 'graphs/policies/b.yaml': ['y.new'] };
  const base = { 'graphs/policies/a.yaml': ['x.one', 'x.gone'], 'graphs/policies/c.yaml': ['z.old'] };
  expect(shrinkBaseline(now, base)).toEqual({ 'graphs/policies/a.yaml': ['x.one'] });
});

test('tokenizeCorpus streams matches into an existing set without changing token boundaries', () => {
  const existing = new Set(['already-there']);
  expect(tokenizeCorpus('max_idle-days 24; approvalMaxHours', existing)).toEqual(
    new Set(['already-there', 'max_idle-days', '24', 'approvalMaxHours']),
  );
  expect(tokenizeCorpus('', existing)).toBe(existing);
});
