// LAND-REFUSAL-SELF-HEAL — one scene per refusal class of the 12-04 06–09Z land ledger (41 decisions → 13 landed):
// refusal → healed by the graph itself → landed (or handed to the fleet repair cell with what it needs). No shadow mode:
// every scene runs tickLand live against a fake GitHub / receipt store / finisher. Expectations are literals.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { finishKindFor, readBook } from './finisher.js';
import { readLedger, tickLand, type LandDeps, type PrInfo, type Receipt } from './land-graph.js';
import { launcherRefusal, loadRefusalHealPolicy, ownOnlyRevert, ownRevertAcrossHeads, parseRefusalHealPolicy, pickRedLine } from './refusal-heal.js';
import type { RepairCellPolicy } from './repair-cell.js';

const dirs: string[] = [];
const tmp = (p: string) => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const ORG = join(mkdtempSync(join(tmpdir(), 'rh-org-')), 'federation.yaml');
writeFileSync(ORG, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
const hx = (n: number, c = 'a') => `${String(n).padStart(6, '0')}${c.repeat(34)}`;
const mk = (n: number, o: Partial<PrInfo> = {}): PrInfo => ({ number: n, head: hx(n), base: 'main', draft: false, state: 'OPEN', title: `pr ${n}`, author: 'TC', files: [`src/f${n}.ts`], headRef: `b${n}`, createdAt: '2026-12-04T05:00:00Z', ...o });
const rc = (pr: number, head: string, o: Partial<Receipt> = {}): Receipt => ({ dir: `/r/${pr}-${head.slice(0, 12)}-gcp4`, head, host: 'gcp4', focused: [`src/f${pr}.test.ts`], rawDir: '', focusedExit: 0, focusedBaseline: { mine: 0, onMain: 0, newFailures: [] }, ...o });
const POLICY: RepairCellPolicy = { perTickMax: 5, cell: { idPrefix: 'LAND-REPAIR-', priority: 'P0', dispatchKind: 'code', owner: 'OP' },
  classes: { 'no-receipt': 'x', 'stale-head': 'x', 'pregate-red': 'fix the red', 'stale-base-revert': 'keep main lines' } };

/** One PR world: receipts keyed pr@head · a scripted pregate launcher (per-launch outcome) · a repair-cell board. */
function world(p: PrInfo, o: { launches?: Array<'refused' | 'green'>; olderHead?: string; staleRevert?: (pr: PrInfo) => { ok: boolean; why?: string } } = {}) {
  const stateRoot = tmp('rh-world-');
  let now = Date.parse('2026-12-04T09:00:00Z');
  const receipts = new Map<string, Receipt>();
  const logs = new Map<string, string>();
  const plan = [...(o.launches ?? [])];
  const launched: string[] = []; const refreshed: string[] = []; const landed: string[] = []; const cells: Array<{ id: string; body: string }> = []; const guard: string[] = [];
  let pending: { head: string; green: boolean } | null = null;
  const d: LandDeps = {
    now: () => new Date(now), stateRoot, mode: 'live', slots: 1, org: { path: ORG },
    listPrs: async () => p.state === 'OPEN' ? [{ ...p }] : [], prNow: async () => ({ ...p }),
    receipt: (n, h) => receipts.get(`${n}@${h}`) ?? null,
    olderReceiptHead: () => o.olderHead ?? null,
    focused: () => ({ pass: 12, fail: 0 }), security: () => [],
    staleRevert: pr => { guard.push(pr.head); return o.staleRevert ? o.staleRevert(pr) : { ok: true }; },
    land: async (pr, r) => { expect(r.head).toBe(pr.head); landed.push(pr.head); p.state = 'MERGED'; return { rc: 0, text: 'merged' }; },
    post: () => {}, record: () => {},
    smartMerge: { mergedHeads: () => [], mergedBaseHead: () => null },
    finisher: {
      launchPregate: pr => {
        const outcome = plan.shift() ?? 'green';
        const log = `/log/${pr.number}-${launched.length}`;
        launched.push(pr.head);
        // a launcher refusal: pregate printed its refusal after the launch line and wrote no receipt
        logs.set(log, `FINISHER_PREGATE_LAUNCH 2026-12-04 pr=${pr.number}\n${outcome === 'refused' ? 'PREGATE_REFUSED NOT_GIT_CWD cwd=/home/x/repo.git — run pregate from inside the PR checkout' : 'PREGATE_HAND_REPORT end'}\n`);
        pending = { head: pr.head, green: outcome === 'green' };
        return { ok: true, pid: 4242, log };
      },
      alive: () => false,
      readLog: path => logs.get(path) ?? null,
      refresh: pr => { refreshed.push(pr.head); return { result: 'up-to-date' }; },
    },
    repairCell: { policy: () => POLICY, board: () => ({ version: '0.4.5', ids: new Set(cells.map(c => c.id)) }), add: (_v, input) => { cells.push({ id: input.id, body: input.body ?? '' }); },
      redLine: (dir, step) => `${dir}/${step}.raw: error TS2322: Type 'string' is not assignable to type 'number'.` },
  };
  const tick = async () => {
    // a pregate launched last tick writes its receipt (or not) before this tick reads
    if (pending) { if (pending.green && pending.head === p.head) receipts.set(`${p.number}@${p.head}`, rc(p.number, p.head)); pending = null; }
    const r = await tickLand(d);
    now += 4 * 60_000;
    return r;
  };
  return { d, tick, receipts, launched, refreshed, landed, cells, guard, stateRoot, ledger: () => readLedger(stateRoot), book: () => readBook(stateRoot) };
}

describe('policy · pure helpers', () => {
  test('the repo policy loads: four launcher markers · 3 relaunches · launch line', () => {
    const p = loadRefusalHealPolicy();
    expect(p.markers).toEqual(['PREGATE_REFUSED NOT_GIT_CWD', 'PREGATE_REFUSED HEAD_NOT_IN_CHECKOUT', 'PREGATE_REFUSED AUTHOR_TREE_DIRTY', 'PREGATE_INFLIGHT_REFUSED']);
    expect(p.maxRelaunches).toBe(3);
    expect(p.launchLine).toBe('FINISHER_PREGATE_LAUNCH');
    expect(() => parseRefusalHealPolicy('version: 1\nmax_relaunches: 2\nlaunch_line: X_Y\n')).toThrow('launcher_refusal_markers');
  });
  test('launcherRefusal reads only the last run after the launch line', () => {
    const p = { markers: ['PREGATE_REFUSED NOT_GIT_CWD'], launchLine: 'FINISHER_PREGATE_LAUNCH' };
    expect(launcherRefusal('FINISHER_PREGATE_LAUNCH a\nPREGATE_REFUSED NOT_GIT_CWD cwd=/x\n', p)).toBe('PREGATE_REFUSED NOT_GIT_CWD');
    expect(launcherRefusal('FINISHER_PREGATE_LAUNCH a\nPREGATE_REFUSED NOT_GIT_CWD cwd=/x\nFINISHER_PREGATE_LAUNCH b\nRED changed-tsc\n', p)).toBeNull();
  });
  test('ownOnlyRevert: every hit «(own)» · a «(not own)» or truncated hit is not proof', () => {
    expect(ownOnlyRevert('src/ux-sim/fake-llm.ts←cce0af6fba (own)')).toBe(true);
    expect(ownOnlyRevert('gate refused this head: a.ts←1111111111 (own), b.ts←2222222222 (own)')).toBe(true);
    expect(ownOnlyRevert('a.ts←1111111111 (own), b.ts←2222222222 (not own)')).toBe(false);
    expect(ownOnlyRevert('a.ts←1111111111 (own), b.ts←22222')).toBe(false);
    expect(ownOnlyRevert('guard error: x')).toBe(false);
  });
  test('finishKindFor: own-only revert → no refresh · stale copy → refresh', () => {
    expect(finishKindFor('stale-base-revert', { why: 'src/ux-sim/fake-llm.ts←cce0af6fba (own)' })).toBeNull();
    expect(finishKindFor('stale-base-revert', { why: 'src/a.ts←cce0af6fba (not own)' })).toBe('refresh');
  });
  test('ownRevertAcrossHeads binds only the same context', () => {
    const row = { at: '2026-12-04T05:30:57Z', mode: 'live' as const, pr: 41990, head: hx(1, 'b'), event: 'refused' as const, cls: 'stale-base-revert' as const, why: 'src/ux-sim/fake-llm.ts←cce0af6fba (own)', ctx: '72a360d13085d36f' };
    expect(ownRevertAcrossHeads([row], 41990, hx(1, 'c'), '72a360d13085d36f')?.head).toBe(hx(1, 'b'));
    expect(ownRevertAcrossHeads([row], 41990, hx(1, 'c'), '0000000000000000')).toBeUndefined();
  });
  test('pickRedLine: the compiler line, else the last line', () => {
    expect(pickRedLine('> tsc\nsrc/a.ts(3,1): error TS2322: bad\nexit 2\n')).toBe('src/a.ts(3,1): error TS2322: bad');
    expect(pickRedLine('one\ntwo\n')).toBe('two');
    expect(pickRedLine('\n\n')).toBeNull();
  });
});

describe('scenes · refusal → healed → landed (live)', () => {
  test('no-receipt: the finisher pregate refused NOT_GIT_CWD → retry (no repair cell) → relaunch green → landed', async () => {
    const p = mk(42713);
    const w = world(p, { launches: ['refused', 'green'] });
    await w.tick(); // no receipt → finisher pregate #1 (refused before measuring)
    await w.tick(); // settle: launcher refusal → «retry» · relaunch #2
    expect(w.book().jobs[`42713@${p.head}`]).toMatchObject({ state: 'running', relaunches: 1 });
    expect(w.cells).toEqual([]);
    await w.tick(); // receipt on file → land
    expect(w.launched).toEqual([p.head, p.head]);
    expect(w.landed).toEqual([p.head]);
    expect(w.ledger().filter(r => r.event === 'card' && r.cls === 'needs-finisher')).toEqual([]);
  });

  test('no-receipt: a launcher that keeps refusing past max_relaunches → one LAND-REPAIR cell (real dead end)', async () => {
    const p = mk(42715);
    const w = world(p, { launches: ['refused', 'refused', 'refused', 'refused'] });
    for (let i = 0; i < 6; i++) await w.tick();
    expect(w.launched.length).toBe(4); // 1 + 3 relaunches
    expect(w.book().jobs[`42715@${p.head}`]?.state).toBe('failed');
    expect(w.cells.map(c => c.id)).toEqual(['LAND-REPAIR-42715']);
    expect(w.landed).toEqual([]);
  });

  test('no-receipt: a job booked «failed» before this heal (NOT_GIT_CWD log) relaunches once deployed', async () => {
    const p = mk(42720);
    const w = world(p, { launches: ['green'] });
    const { writeBook } = await import('./finisher.js');
    writeBook(w.stateRoot, { jobs: { [`42720@${p.head}`]: { pr: 42720, head: p.head, kind: 'pregate', state: 'failed', at: '2026-12-04T07:26:48.812Z', need: 'receipt', log: '/log/legacy', why: 'pregate exited without a green receipt' } } });
    (w.d.finisher as { readLog: (x: string) => string | null }).readLog = x => x === '/log/legacy' ? 'PREGATE_AUTO_HOST gcp4\nPREGATE_REFUSED NOT_GIT_CWD cwd=/home/x/repo.git\n' : null;
    await w.tick(); // legacy failed job, never measured → relaunched
    await w.tick(); // green → land
    expect(w.launched).toEqual([p.head]);
    expect(w.landed).toEqual([p.head]);
  });

  test('stale-head: receipt of an older head with another own diff → finisher pregate (refused → relaunch) → landed', async () => {
    const p = mk(41332);
    const w = world(p, { launches: ['refused', 'green'], olderHead: hx(41332, 'f') });
    await w.tick();
    expect(w.ledger().find(r => r.event === 'decision')).toMatchObject({ action: 'refuse', cls: 'stale-head', next: { owner: 'land-graph', action: 'finisher pregate' } });
    await w.tick();
    await w.tick();
    expect(w.landed).toEqual([p.head]);
    expect(w.cells).toEqual([]);
  });

  test('stale-base-revert (own): no refresh loop · a main-merge head with the same context never takes the slot · own fix → landed', async () => {
    const p = mk(41990);
    let fixed = false;
    const w = world(p, { staleRevert: () => fixed ? { ok: true } : { ok: false, why: 'src/ux-sim/fake-llm.ts←cce0af6fba (own)' } });
    w.receipts.set(`41990@${p.head}`, rc(41990, p.head));
    await w.tick(); // live guard refuses (own) → no refresh
    await w.tick();
    expect(w.refreshed).toEqual([]);
    expect(w.ledger().filter(r => r.event === 'refused' && r.cls === 'stale-base-revert').map(r => r.autoMerge ?? false)).toEqual([false]);
    expect(w.cells.map(c => c.id)).toEqual(['LAND-REPAIR-41990']); // the fleet conductor's land-repair capsule takes it
    // someone merges main: new head, same own diff → the receipt is carried (same dir) → the same refusal context
    const merged = hx(41990, 'm');
    w.receipts.set(`41990@${merged}`, { ...rc(41990, p.head), head: merged, reusedFrom: p.head, reusedVia: 'patch-id' });
    p.head = merged;
    const guardCalls = w.guard.length;
    await w.tick();
    expect(w.guard.length).toBe(guardCalls); // bound by the earlier head's refusal — no land slot, no guard run
    expect(w.ledger().filter(r => r.event === 'decision' && r.head === merged).pop()).toMatchObject({ action: 'refuse', cls: 'stale-base-revert' });
    // the repair capsule keeps main's lines: new own diff → new receipt → guard clean → landed
    const repaired = hx(41990, 'r');
    p.head = repaired; fixed = true;
    w.receipts.set(`41990@${repaired}`, rc(41990, repaired));
    await w.tick();
    expect(w.landed).toEqual([repaired]);
    expect(w.refreshed).toEqual([]);
  });

  test('stale-base-revert (not own · stale copy): still the smart-merge refresh', async () => {
    const p = mk(42001);
    const w = world(p, { staleRevert: () => ({ ok: false, why: 'src/other.ts←cce0af6fba (not own)' }) });
    w.receipts.set(`42001@${p.head}`, rc(42001, p.head));
    await w.tick();
    expect(w.refreshed).toEqual([p.head]);
  });

  test('pregate-red (changed-tsc): fleet repair cell carries the red line and the receipt → repaired head → landed', async () => {
    const p = mk(42723);
    const w = world(p);
    w.receipts.set(`42723@${p.head}`, rc(42723, p.head, { red: { failed: [{ name: 'changed-tsc', exit: 1 }] } }));
    await w.tick();
    expect(w.cells.map(c => c.id)).toEqual(['LAND-REPAIR-42723']);
    expect(w.cells[0]!.body).toContain(`refusal: pregate-red — pregate RED: changed-tsc=1 · red line changed-tsc: /r/42723-${p.head.slice(0, 12)}-gcp4/changed-tsc.raw: error TS2322`);
    const repaired = hx(42723, 'r');
    p.head = repaired;
    w.receipts.set(`42723@${repaired}`, rc(42723, repaired));
    await w.tick();
    expect(w.landed).toEqual([repaired]);
  });
});
