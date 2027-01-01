// OPS-VALUES-LEDGER-DOORS — scenes (throughput keys · OP 12-18 r1d split): the ledger value covers the YAML · no ledger → YAML ·
// every refusal (range · writer · why · unregistered · deferred money key · cross-key · unset) is a rejected audit row · transitions
// stay valid after every expiry and unset · two processes racing on the door never land an invalid pair · two processes opening a
// fresh ledger both migrate and write · the derived snapshot is reported (match · edited) and rebuilt by sync · first application
// (hand pool max/min/step · hands.yaml active_pool · a mix row) through the live readers.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { applyOverlay, checkValue, ruleFor, type OpsValueRow } from './index.js';
import { opsCachePath, opsRegistryPath, repoRoot, resetOpsValuesMemo, resolveOpsValues, setOpsValue, showRows, syncSnapshot, unsetOpsValue, withOpsValues } from './live.js';
import { OpsValueStore } from './store.js';
import { opsNumber } from './reader.js';
import { readOpsRegistry } from './registry.js';
import { liveHandPoolScalePolicy } from '../hand-pool-scale/live.js';
import * as pack from '../resource-facts/llm-pack.js';
import * as mix from '../resource-facts/llm-mix.js';

const REG = readOpsRegistry(opsRegistryPath());
const yamlOf = (f: string): unknown => parse(readFileSync(join(repoRoot(), 'graphs', 'policies', f), 'utf8'));
const MAX = 'burst-actuators.yaml#hand_pool.max_hands';
const MIN_K = 'burst-actuators.yaml#hand_pool.min_hands';
const BUDGET = 'burst-actuators.yaml#hand_pool.provider_usd_per_hand_hour';
const yamlMax = (): number => (yamlOf('burst-actuators.yaml') as { hand_pool: { max_hands: number } }).hand_pool.max_hands;

let root: string;
const prevState = process.env.ELANOUS_STATE_DIR;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'ops-values-')); process.env.ELANOUS_STATE_DIR = root; resetOpsValuesMemo(); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); if (prevState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prevState; resetOpsValuesMemo(); });

const raceScript = (dir: string, key: string, v: string): string =>
  `import { setOpsValue } from ${JSON.stringify(join(import.meta.dir, 'live.ts'))}; const r = await setOpsValue({ key: ${JSON.stringify(key)}, value: ${JSON.stringify(v)}, by: 'OP', why: 'race' }, { stateRoot: ${JSON.stringify(dir)} }); console.log(r.ok ? 'ok' : 'refused');`;
async function race(dir: string, a: [string, string], b: [string, string]): Promise<string[]> {
  const env = { ...process.env, ELANOUS_STATE_DIR: dir };
  const pa = Bun.spawn(['bun', '-e', raceScript(dir, ...a)], { stdout: 'pipe', stderr: 'pipe', env });
  const pb = Bun.spawn(['bun', '-e', raceScript(dir, ...b)], { stdout: 'pipe', stderr: 'pipe', env });
  await Promise.all([pa.exited, pb.exited]);
  const out = async (p: typeof pa): Promise<string> => (await new Response(p.stdout).text()).trim() || `crash: ${(await new Response(p.stderr).text()).trim().split('\n').slice(0, 6).join(' | ').slice(0, 300)}`;
  return [await out(pa), await out(pb)];
}

test('opsNumber uses the supplied clock on both sides of an expiry even with a memoized ledger', async () => {
  const key = 'land-train.yaml#system_share_pct';
  const start = Date.parse('2025-01-01T00:00:00Z');
  const end = Date.parse('2025-01-01T01:00:00Z');
  expect((await setOpsValue({ key, value: 25, by: 'OP', why: 'expiry test', untilMs: end }, { stateRoot: root, now: new Date(start) })).ok).toBe(true);
  expect(opsNumber(key, root, end - 1)).toBe(25);
  expect(opsNumber(key, root, end - 1)).toBe(25);
  expect(opsNumber(key, root, end)).toBe(0);
  expect(opsNumber(key, root, end + 1)).toBe(0);
  expect(() => opsNumber('missing.yaml#unknown', root, end)).toThrow('Unknown numeric ops key');
});

describe('registry (pure)', () => {
  test('money clamps both the fallback and a previously accepted row after a range change', () => {
    const key = 'vm-budget.yaml#monthly_cap_krw';
    const rule = ruleFor(REG, key)!;
    const row = { key, value: rule.max! + 1, by: 'CROWN', why: 'CEO «approved»', rev: 1, until: null, setAt: new Date().toISOString() };
    const doc = { monthly_cap_krw: 0 };
    expect(applyOverlay(REG, rule.file, doc, [], 0).doc).toEqual({ monthly_cap_krw: rule.min });
    expect(applyOverlay(REG, rule.file, doc, [row], 0).doc).toEqual({ monthly_cap_krw: rule.max });
  });
  test('the shipped registry parses · every exact key and every deferred key exists in its YAML', () => {
    for (const k of [...REG.keys.filter(k => !k.path.includes('*')).map(k => k.pattern), ...Object.keys(REG.deferred)]) {
      const [file, path] = k.split('#') as [string, string];
      let cur: unknown = yamlOf(file);
      for (const s of path.split('.')) cur = (cur as Record<string, unknown>)[s];
      expect(cur === undefined ? `${k} missing` : 'ok').toBe('ok');
    }
    expect(Object.keys(REG.deferred)).toContain(BUDGET);
    expect(ruleFor(REG, BUDGET)).toBeNull();
  });
  test('every lever of the flow meeting has a number', () => {
    const { stages } = yamlOf('flow-levers.yaml') as { stages: Record<string, { key: string }[]> };
    const keys = Object.values(stages).flat().map(l => l.key);
    expect(keys.length).toBeGreaterThan(5);
    for (const key of keys) expect({ key, value: opsNumber(key, root) }).toEqual({ key, value: expect.any(Number) });
  });
  test('a wildcard rule matches a concrete mix row · an unregistered key is not an operating value', () => {
    expect(ruleFor(REG, 'llm/mix.yaml#mix.hand-hard.subscription')?.pattern).toBe('llm/mix.yaml#mix.*.*');
    expect(ruleFor(REG, 'burst-actuators.yaml#hand_pool.quarantine_h')).toBeNull();
  });
  test('range · whole number · sum · missing path are refused, never clamped', () => {
    const r = ruleFor(REG, MAX)!;
    expect(checkValue(r, MAX, 500, 30)).toContain('outside');
    expect(checkValue(r, MAX, 3.5, 30)).toContain('whole number');
    expect(checkValue(r, MAX, 40, 30)).toBeNull();
    const m = ruleFor(REG, 'llm/mix.yaml#mix.hand-easy.subscription')!;
    expect(checkValue(m, 'llm/mix.yaml#mix.hand-easy.subscription', { luna: 50, grok: 40 }, {})).toContain('sum to 90');
    expect(checkValue(r, MAX, 40, undefined)).toContain('no such path');
  });
  test('overlay: ledger over YAML · an expired row = YAML · a row out of the current range is cut to it · a wrong shape is skipped (YAML wins)', () => {
    const doc = yamlOf('burst-actuators.yaml');
    const now = Date.parse('2026-12-18T12:00:00Z');
    const row = (value: number, until: string | null = null): OpsValueRow => ({ key: MAX, value, rev: 1, by: 'OP', why: 't', until, setAt: '2026-12-18T11:00:00Z' });
    expect((applyOverlay(REG, 'burst-actuators.yaml', doc, [row(40)], now).doc as { hand_pool: { max_hands: number } }).hand_pool.max_hands).toBe(40);
    expect(applyOverlay(REG, 'burst-actuators.yaml', doc, [row(40, '2026-12-18T11:30:00Z')], now).doc).toEqual(doc);
    const cut = applyOverlay(REG, 'burst-actuators.yaml', doc, [row(999)], now), top = ruleFor(REG, MAX)!.max;
    expect((cut.doc as { hand_pool: { max_hands: number } }).hand_pool.max_hands).toBe(top!);
    expect(cut.notes.join()).toContain(`cut to ${top}`);
    const skipped = applyOverlay(REG, 'burst-actuators.yaml', doc, [row(3.5)], now);
    expect(skipped.doc).toEqual(doc);
    expect(skipped.notes.join()).toContain('skipped');
  });
});

describe('the door ⊕ the reader hook (live · isolated state root)', () => {
  test('no ledger → the YAML default (doc unchanged)', () => {
    const doc = yamlOf('burst-actuators.yaml');
    expect(withOpsValues('burst-actuators.yaml', doc, { stateRoot: root })).toBe(doc);
    expect(resolveOpsValues(root).source).toBe('none');
  });

  test('HOTFIX 12-22: the reader accepts a numeric now (liveFleetSlots passed a number → TypeError → cap 0)', async () => {
    expect((await setOpsValue({ key: MAX, value: '41', by: 'guardian', why: 'test' }, { stateRoot: root })).ok).toBe(true);
    const doc = parse(readFileSync(join(repoRoot(), 'graphs/policies/burst-actuators.yaml'), 'utf8'));
    expect(() => withOpsValues('burst-actuators.yaml', doc, { stateRoot: root, now: Date.now() })).not.toThrow();
    expect(() => withOpsValues('burst-actuators.yaml', doc, { stateRoot: root, now: new Date() })).not.toThrow();
    expect((await unsetOpsValue(MAX, 'OP', 'back', { stateRoot: root })).ok).toBe(true);
  });

  test('set → the reader sees the ledger value · show names source, rev, snapshot and reader rev · unset → YAML again', async () => {
    const r = await setOpsValue({ key: MAX, value: '40', by: 'guardian', why: 'test' }, { stateRoot: root });
    expect(r).toMatchObject({ ok: true, value: 40, prev: null });
    expect(liveHandPoolScalePolicy().maxHands).toBe(40);
    const s = showRows({ stateRoot: root });
    expect(s.rows.find(x => x.key === MAX)).toMatchObject({ effective: 40, source: 'ledger' });
    expect(s.rows.find(x => x.key === BUDGET)).toMatchObject({ source: 'deferred' });
    expect(s.snapshot).toBe(`matches rev ${r.rev}`);
    expect(Object.values(s.readers)[0]?.['burst-actuators.yaml']?.rev).toBe(r.rev!);
    expect((await unsetOpsValue(MAX, 'OP', 'back', { stateRoot: root })).ok).toBe(true);
    expect(liveHandPoolScalePolicy().maxHands).toBe(yamlMax());
  });

  test('refusals: every refused set / unset is a rejected audit row naming its key and reason · value unchanged', async () => {
    const UNREG = 'burst-actuators.yaml#hand_pool.quarantine_h';
    const cases: [() => Promise<{ error?: string }>, string, string][] = [
      [() => setOpsValue({ key: MAX, value: '999', by: 'OP', why: 'x' }, { stateRoot: root }), MAX, 'outside'],
      [() => setOpsValue({ key: MAX, value: '40', by: 'HAND-07', why: 'x' }, { stateRoot: root }), MAX, 'may not write'],
      [() => setOpsValue({ key: MAX, value: '40', by: 'OP', why: ' ' }, { stateRoot: root }), MAX, '--why'],
      [() => setOpsValue({ key: UNREG, value: '1', by: 'OP', why: 'x' }, { stateRoot: root }), UNREG, 'not a registered'],
      [() => setOpsValue({ key: BUDGET, value: '900', by: 'GUARDIAN', why: 'x' }, { stateRoot: root }), BUDGET, 'not ledger-adjustable yet'],
      // min_hands above the live max_hands → the reader would throw → refused at the door
      [() => setOpsValue({ key: MIN_K, value: '45', by: 'OP', why: 'x' }, { stateRoot: root }), MIN_K, 'would not parse'],
      [() => unsetOpsValue(MAX, 'HAND-07', 'x', { stateRoot: root }), MAX, 'may not write'],
      [() => unsetOpsValue(MAX, 'OP', ' ', { stateRoot: root }), MAX, '--why'],
      [() => unsetOpsValue(MAX, 'OP', 'x', { stateRoot: root }), MAX, 'no ledger value'],
    ];
    for (const [run, , reason] of cases) expect((await run()).error).toContain(reason);
    const s = OpsValueStore.open(root)!;
    const rejected = s.history().filter(h => h.type === 'rejected').reverse();
    s.close();
    expect(rejected.map(h => h.key)).toEqual(cases.map(c => c[1]));
    rejected.forEach((h, i) => expect(h.error).toContain(cases[i]![2]));
    expect(resolveOpsValues(root).rows.length).toBe(0);
  });

  test('money approval must be on a CEO signature line and refusals are audited', async () => {
    const key = 'vm-budget.yaml#monthly_cap_krw';
    const set = (why: string) => setOpsValue({ key, value: 2800000, by: 'CROWN', why }, { stateRoot: root });
    syncSnapshot({ stateRoot: root });
    expect((await set('context\nCEO «approved»\nreason')).ok).toBe(true);
    for (const why of ['unsigned', 'mention CEO «approved»', 'CEO «approved» trailing']) {
      expect((await set(why)).forbidden).toBe(true);
    }
    const store = OpsValueStore.open(root)!;
    try {
      expect(store.history().map(row => row.type)).toEqual(['rejected', 'rejected', 'rejected', 'set']);
      expect(store.get(key)?.value).toBe(2800000);
    } finally { store.close(); }
  });

  test('paid hand counts require approval on unset and clamp when bounds narrow', async () => {
    const key = 'llm/hands.yaml#claude_code.scale.max';
    const why = 'CEO «synthetic approval»';
    const deps = { stateRoot: root };
    syncSnapshot(deps);
    expect((await setOpsValue({ key, value: 2, by: 'CROWN', why }, deps)).ok).toBe(true);
    expect((await unsetOpsValue(key, 'DIRECTOR', 'no quote', deps)).forbidden).toBe(true);
    const narrowed = { ...REG, keys: [{ ...ruleFor(REG, key)!, max: 1 }] };
    const doc = { claude_code: { scale: { max: 0 } } };
    expect(applyOverlay(narrowed, 'llm/hands.yaml', doc, resolveOpsValues(root).rows, Date.now()).applied[0]?.value).toBe(1);
    expect((await unsetOpsValue(key, 'CROWN', why, deps)).ok).toBe(true);
  });

  test('the switch that deletes fixed machines moves on the words of the CEO only, and anyone may take it back', async () => {
    const key = 'machine-lifecycle.yaml#replace_deletes', deps = { stateRoot: root };
    const set = (by: string, why: string) => setOpsValue({ key, value: 1, by, why }, deps);
    for (const by of ['GUARDIAN', 'OP', 'TC']) expect((await set(by, 'CEO «yes»')).forbidden).toBe(true); // a quote in the wrong hands
    expect((await set('DIRECTOR', 'disk is short')).forbidden).toBe(true);                               // the right hand without a quote
    expect((await set('CROWN', 'CEO « »')).forbidden).toBe(true);                                         // an empty quote
    expect(resolveOpsValues(root).rows.length).toBe(0);
    expect((await set('DIRECTOR', 'CEO «synthetic yes»')).ok).toBe(true);
    expect((await setOpsValue({ key, value: 0, by: 'GUARDIAN', why: 'stop' }, deps)).ok).toBe(true); // off by value, as a person would type it
    expect((await set('GUARDIAN', 'on again')).forbidden).toBe(true);
    expect((await unsetOpsValue(key, 'GUARDIAN', 'done', deps)).ok).toBe(true);
    // its neighbour stays with the guardian
    expect((await setOpsValue({ key: 'machine-lifecycle.yaml#disk_clean', value: 1, by: 'GUARDIAN', why: 'short' }, deps)).ok).toBe(true);
  });

  test('transitions: a value leaning on a temporary one is refused (expiry) · an unset that would break the rest is refused', async () => {
    const now = new Date();
    expect((await setOpsValue({ key: MAX, value: '60', by: 'OP', why: 'x', untilMs: now.getTime() + 3600_000 }, { stateRoot: root, now })).ok).toBe(true);
    // min 45 is valid while max is 60, but not after max expires back to the YAML value
    expect((await setOpsValue({ key: MIN_K, value: '45', by: 'OP', why: 'x' }, { stateRoot: root, now })).error).toContain('after the expiry');
    // a min that ends before the max is fine
    expect((await setOpsValue({ key: MIN_K, value: '45', by: 'OP', why: 'x', untilMs: now.getTime() + 1800_000 }, { stateRoot: root, now })).ok).toBe(true);
    // unsetting the max while min 45 is live would leave min 45 above the YAML max
    expect((await unsetOpsValue(MAX, 'OP', 'x', { stateRoot: root, now })).error).toContain('would not parse now');
  });

  test('two processes racing min up / max down never both land an invalid pair (validate ⊕ write under one IMMEDIATE lock)', async () => {
    for (let i = 0; i < 3; i++) {
      await unsetOpsValue(MIN_K, 'OP', 'reset', { stateRoot: root }); await unsetOpsValue(MAX, 'OP', 'reset', { stateRoot: root });
      const outs = await race(root, [MIN_K, '20'], [MAX, '10']);
      expect(outs.filter(o => o === 'ok').length).toBe(1);
      resetOpsValuesMemo();
      const cur = Object.fromEntries(resolveOpsValues(root).rows.map(r => [r.key, r.value]));
      expect(((cur[MIN_K] as number | undefined) ?? 2) <= ((cur[MAX] as number | undefined) ?? yamlMax())).toBe(true);
    }
  }, 60_000);

  test('two processes opening a fresh ledger at once both create the tables and write (idempotent migration)', async () => {
    for (let i = 0; i < 3; i++) {
      const dir = mkdtempSync(join(tmpdir(), 'ops-values-fresh-'));
      try {
        expect(await race(dir, [MAX, '40'], ['burst-actuators.yaml#hand_pool.step', '3'])).toEqual(['ok', 'ok']);
        const s = OpsValueStore.open(dir)!; const sets = s.history().filter(r => r.type === 'set').length; s.close();
        expect(sets).toBe(2);
      } finally { rmSync(dir, { recursive: true, force: true }); }
    }
  });

  test('the derived snapshot: a hand edit is reported (never read) and sync rebuilds it', async () => {
    const r = await setOpsValue({ key: MAX, value: '40', by: 'OP', why: 'x' }, { stateRoot: root });
    const p = opsCachePath(root);
    writeFileSync(p, readFileSync(p, 'utf8').replace('value: 40', 'value: 150'));
    expect(showRows({ stateRoot: root }).snapshot).toContain('edited');
    expect(liveHandPoolScalePolicy().maxHands).toBe(40);   // readers read the ledger, not the snapshot
    expect(syncSnapshot({ stateRoot: root })).toEqual({ rev: r.rev!, values: 1 });
    expect(showRows({ stateRoot: root }).snapshot).toBe(`matches rev ${r.rev}`);
  });

  test('first application: hands.yaml active_pool.size and a mix row move through the pack / mix readers', async () => {
    pack.resetLlmPackCache(); mix.resetLivePacing();
    const size0 = pack.llmActivePool()!.size;
    expect((await setOpsValue({ key: 'llm/hands.yaml#active_pool.size', value: String(size0 - 4), by: 'GUARDIAN', why: 'x' }, { stateRoot: root })).ok).toBe(true);
    expect(pack.llmActivePool()!.size).toBe(size0 - 4);
    expect((await setOpsValue({ key: 'llm/hands.yaml#claude_code.scale.max', value: '2', by: 'GUARDIAN', why: 'x' }, { stateRoot: root })).error).toContain('CEO quote');
    const row = { luna: 40, 'glm-flash': 30, grok: 20, 'or-glm-flash': 5, 'or-luna': 3, 'or-glm': 2 };
    expect((await setOpsValue({ key: 'llm/mix.yaml#mix.hand-easy.subscription', value: JSON.stringify(row), by: 'GUARDIAN', why: 'x' }, { stateRoot: root })).ok).toBe(true);
    expect(JSON.stringify(mix.loadMix().policy).includes('"luna":40')).toBe(true);
  });
});
