import { afterAll, describe, expect, test, setSystemTime } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveLandDeskDeps } from '../cli/land-graph-cli.js';
import { setOverride, clearOverride } from '../kit/resource-facts/llm-override.js';
import { tickLand, type PrInfo } from './land-graph.js';

const root = mkdtempSync(join(tmpdir(), 'land-decide-overlay-'));
const ledger = join(root, 'ledger.jsonl');
const previousLedger = process.env.RESOURCE_FACTS_LEDGER;
process.env.RESOURCE_FACTS_LEDGER = ledger;
mkdirSync(join(root, 'graphs/loop-agents/train-manager'), { recursive: true });
mkdirSync(join(root, 'graphs/policies'), { recursive: true });
writeFileSync(join(root, 'graphs/loop-agents/train-manager/agent.yaml'), 'policies:\n  decide_budget_sec: 180\n');
writeFileSync(join(root, 'graphs/policies/land-train.yaml'), readFileSync(join(import.meta.dir, '../../graphs/policies/land-train.yaml')));
afterAll(() => {
  setSystemTime();
  if (previousLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER;
  else process.env.RESOURCE_FACTS_LEDGER = previousLedger;
  rmSync(root, { recursive: true, force: true });
});

describe('landing runtime override', () => {
  test('next tick sees a 600s overlay and returns to YAML after two hours', () => {
    const now = new Date('2026-12-10T00:00:00Z');
    setSystemTime(now);
    const tick = () => liveLandDeskDeps(root, root, { includeFactsDesk: true });
    expect(tick().decideBudgetSec).toBe(180);
    const set = setOverride({ by: 'OP', scope: 'land-decide', action: 'land-budget:600', why: 'test', until: '2h', now }, ledger);
    expect('event' in set).toBe(true);
    expect(tick().decideBudgetSec).toBe(600);
    setSystemTime(new Date('2026-12-10T02:00:00Z'));
    expect(tick().decideBudgetSec).toBe(180);
  });
  test('actual ticks spend the overlay budget and revert at expiry', async () => {
    const now = new Date('2026-12-12T00:00:00Z');
    setSystemTime(now);
    const set = setOverride({ by: 'OP', scope: 'land-decide', action: 'land-budget:600', why: 'tick simulation', until: '2h', now }, ledger);
    if (!('event' in set)) throw new Error(set.error);
    const prs: PrInfo[] = Array.from({ length: 8 }, (_, i) => ({ number: i + 1, head: String(i + 1).padStart(40, '0'), base: 'main', draft: false, state: 'OPEN', title: 'test', author: 'test', files: [`src/${i}.ts`] }));
    const run = async (name: string) => {
      let clock = 0;
      const tickRoot = join(root, name);
      const policy = liveLandDeskDeps(tickRoot, root, { includeFactsDesk: false });
      return tickLand({ ...policy, desk: undefined, finisherDesk: undefined, now: () => new Date(), stateRoot: tickRoot, mode: 'live', slots: 1,
        listPrs: async () => prs, prNow: async n => prs.find(p => p.number === n) ?? null,
        receipt: () => { clock += 100_000; return null; }, olderReceiptHead: () => null,
        focused: () => ({ pass: 1, fail: 0 }), security: () => [], land: async () => ({ rc: 0, text: '' }),
        post: () => {}, record: () => {}, clock: () => clock });
    };
    const active = await run('active');
    setSystemTime(new Date('2026-12-12T02:00:00Z'));
    const expired = await run('expired');
    expect(active.budget?.deferredDecides).toBe(2);
    expect(expired.budget?.deferredDecides).toBe(6);
  });
  test('TRAIN-MANAGER is limited to landing overrides', () => {
    expect('event' in setOverride({ by: 'TRAIN-MANAGER', scope: 'land-decide', action: 'land-budget:600', why: 'test' }, ledger)).toBe(true);
    expect('error' in setOverride({ by: 'TRAIN-MANAGER', scope: '*', action: 'skip', why: 'test' }, ledger)).toBe(true);
  });
  test('clamps budget at write time', () => {
    for (const [value, expected] of [['0', '1'], ['999999', '86400']]) {
      const result = setOverride({ by: 'OP', scope: 'land-decide', action: `land-budget:${value}`, why: 'bounds', until: '2h' }, ledger);
      if (!('event' in result)) throw new Error(result.error);
      expect(result.event.action === `land-budget:${expected}`).toBe(true);
    }
  });
  test('scope, mode, rank and clearing follow policy ledger rules', () => {
    const now = new Date('2026-12-11T00:00:00Z');
    setSystemTime(now);
    expect('error' in setOverride({ by: 'OP', scope: '*', action: 'land-budget:600', why: 'test', now }, ledger)).toBe(true);
    const set = setOverride({ by: 'OP', scope: 'land-decide', action: 'land-mode:fanout', why: 'test', until: '2h', now }, ledger);
    if (!('event' in set)) throw new Error(set.error);
    const tick = () => liveLandDeskDeps(root, root, { includeFactsDesk: true });
    expect(tick().decidePolicy?.mode).toBe('fanout');
    const lower = setOverride({ by: 'GUARDIAN', scope: 'land-decide', action: 'land-mode:inline', why: 'test', until: '2h', now }, ledger);
    expect('event' in lower).toBe(true);
    expect(tick().decidePolicy?.mode).toBe('fanout');
    const clear = clearOverride({ id: set.event.id, by: 'OP', why: 'test', now }, ledger);
    expect('event' in clear).toBe(true);
    expect(tick().decidePolicy?.mode).toBe('inline');
  });
});
