import { describe, expect, test } from 'bun:test';
import { afterEach } from 'bun:test';
import { mkdirSync, mkdtempSync as makeTempDir, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { observeSteward } from './observe.js';
import { runStewardTick, liveStewardPolicy } from './tick.js';
import { livePrTriagePolicy } from '../pr-aging/index.js';

const roots: string[] = [];
function mkdtempSync(prefix: string): string {
  const root = makeTempDir(prefix);
  roots.push(root);
  return root;
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const NOW = Date.parse('2026-12-19T10:00:00Z');

describe('PR-STEWARD observe', () => {
  test('no inventory → every KPI null (unmeasured, never 0) · the file is written', () => {
    const root = mkdtempSync(join(tmpdir(), 'pr-steward-obs-'));
    const o = observeSteward({ stateRoot: root, home: join(root, 'home'), nowMs: NOW, windowMs: 3_600_000 });
    expect(Object.values(o.kpi).every(v => v === null)).toBe(true);
    expect(JSON.parse(readFileSync(join(root, 'home', 'pr-steward.json'), 'utf8')).kpi.open_pr_inventory).toBeNull();
  });
  test('inventory numbers and windowed steward / gate rows are read', () => {
    const root = mkdtempSync(join(tmpdir(), 'pr-steward-obs-'));
    mkdirSync(join(root, 'land-graph'), { recursive: true }); mkdirSync(join(root, 'pr-steward'), { recursive: true });
    writeFileSync(join(root, 'land-graph', 'pr-triage.json'), JSON.stringify({ inventory: { open_pr_inventory: 406, pr_age_p90_h: 70.5, draft_stale_24h: 12, red_fail_untouched_4h: 3 } }));
    const at = new Date(NOW - 60_000).toISOString(); const old = new Date(NOW - 7_200_000).toISOString();
    writeFileSync(join(root, 'pr-steward', 'steward.jsonl'), [{ at, act: 'close', ok: true }, { at, act: 'repair', ok: true }, { at: old, act: 'close', ok: true }, { at, act: 'close', ok: false }].map(x => JSON.stringify(x)).join('\n') + '\n');
    writeFileSync(join(root, 'pr-steward', 'create-gate.jsonl'), JSON.stringify({ at, decision: 'refuse' }) + '\n');
    const o = observeSteward({ stateRoot: root, home: join(root, 'home'), nowMs: NOW, windowMs: 3_600_000 });
    expect(o.kpi).toEqual({ open_pr_inventory: 406, pr_age_p90_h: 70.5, draft_stale_24h: 12, red_fail_untouched_4h: 3 });
    expect(o.acts).toEqual({ close: 1, repair: 1, 'close:refused': 1 });
    expect(o.gate).toEqual({ refuse: 1 });
    expect(o.lastRun).toEqual({ at, acts: { close: 1, repair: 1, 'close:refused': 1 } });
    expect(o.unreadable).toEqual([]);
  });
  test('the last triage run\'s acts stay readable after the window (one tick = one `at`) · an unreadable ledger is named, not a silent zero', () => {
    const root = mkdtempSync(join(tmpdir(), 'pr-steward-obs-'));
    mkdirSync(join(root, 'pr-steward'), { recursive: true });
    const run1 = new Date(NOW - 5 * 3_600_000).toISOString(); const run2 = new Date(NOW - 3 * 3_600_000).toISOString();
    writeFileSync(join(root, 'pr-steward', 'steward.jsonl'), [{ at: run1, act: 'close', ok: true }, { at: run2, act: 'ready', ok: true }, { at: run2, act: 'repair', ok: true }].map(x => JSON.stringify(x)).join('\n') + '\n');
    mkdirSync(join(root, 'pr-steward', 'create-gate.jsonl'), { recursive: true }); // a directory: exists but cannot be read as a file
    const o = observeSteward({ stateRoot: root, home: join(root, 'home'), nowMs: NOW, windowMs: 3_600_000 });
    expect(o.acts).toEqual({});
    expect(o.lastRun).toEqual({ at: run2, acts: { ready: 1, repair: 1 } });
    expect(o.unreadable.length).toBe(1);
  });
  test('two runs through the real tick: an acting run then an empty run → the last run is the empty one', async () => {
    const root = mkdtempSync(join(tmpdir(), 'pr-steward-obs-'));
    const pol = liveStewardPolicy()!; const triage = livePrTriagePolicy()!;
    const eff = { ready: () => ({ ok: true }), close: () => ({ ok: true }), post: () => {} };
    const draft = { pr: 5, head: 'e'.repeat(40), base: 'main', draft: true, title: 'w', labels: [], held: false, green: triage.greenStatuses[0]!, olderReceipt: false,
      redSteps: [], landRefusals: [], cell: null, headRef: 'fleet/implement-5', headAt: { at: NOW - 3_600_000, source: 'commit' } } as never;
    runStewardTick({ stateRoot: root, prs: [draft], policy: pol, triage, now: new Date(NOW - 600_000), effects: eff });
    runStewardTick({ stateRoot: root, prs: [], policy: pol, triage, now: new Date(NOW), effects: eff });
    const o = observeSteward({ stateRoot: root, home: join(root, 'home'), nowMs: NOW, windowMs: 3_600_000 });
    expect(o.lastRun).toEqual({ at: new Date(NOW).toISOString(), acts: { run: 1 } });
  });
});
