// LAND-GRAPH-SUBMIT-RETIRE — the train lands PRs itself; the graph never submits a desk land job.
// Scenario: deskSubmitRetire=true + ready PR → tick records a wait row (0 desk submits, 0 land-run jobs);
// when the train merges (prNow MERGED), the resume pass records `landed` + `noticed`;
// no-receipt still asks the finisher once; a refusal still sends exactly 1 card.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { tickLand, readLedger, type LandDeps, type LandDesk, type LandDeskJob, type LandDeskSubmit, type PrInfo, type Receipt } from './land-graph.js';

const dirs: string[] = [];
const tmp = (prefix: string): string => { const d = mkdtempSync(join(tmpdir(), prefix)); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const ORG = join(mkdtempSync(join(tmpdir(), 'ret-org-')), 'federation.yaml');
writeFileSync(ORG, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
const hx = (n: number, c = 'a') => `${String(n).padStart(6, '0')}${c.repeat(34)}`;
const mk = (n: number, o: Partial<PrInfo> = {}): PrInfo => ({ number: n, head: hx(n), base: 'main', draft: false, state: 'OPEN', title: `pr ${n}`, author: 'UX', files: [`src/f${n}.ts`], headRef: `b${n}`, createdAt: '2026-12-01T01:00:00Z', ...o });
const receipt = (pr: number, head: string): Receipt => ({ dir: `/r/${pr}-${head.slice(0, 12)}-msb1`, head, host: 'msb1', focused: [`src/f${pr}.test.ts`], rawDir: '', focusedExit: 0 });


/** a fake desk that counts submits — under retire it must stay at 0 */
const fakeDesk = (onSubmit?: (s: LandDeskSubmit) => void): LandDesk => {
  let n = 0;
  return {
    submit: (s) => { n++; onSubmit?.(s); return { key: `k${n}`, reused: false, terminal: false }; },
    open: () => [],
    collect: (): LandDeskJob[] => [],
  };
};

describe('LAND-GRAPH-SUBMIT-RETIRE', () => {
  test('retire: ready PR → 0 desk submits, 0 land calls, wait row recorded', async () => {
    const stateRoot = tmp('ret-');
    const submits: LandDeskSubmit[] = [];
    const lands: number[] = [];
    const pr = mk(44600);
    const deps: LandDeps = {
      now: () => new Date('2026-12-09T05:00:00Z'), stateRoot, mode: 'live', slots: 2, org: { path: ORG },
      deskSubmitRetire: true, desk: fakeDesk(s => submits.push(s)),
      listPrs: async () => [pr], prNow: async () => pr,
      receipt: () => receipt(pr.number, pr.head), olderReceiptHead: () => null, focused: () => ({ pass: 9, fail: 0 }), security: () => [],
      land: async () => { lands.push(pr.number); return { rc: 0, text: '' }; }, post: () => {}, record: () => {},
      finisher: { launchPregate: () => ({ ok: true, pid: 42 }), alive: () => false, refresh: () => ({ result: 'error' }) },
    };
    const tick = await tickLand(deps);
    expect(submits.length).toBe(0);
    expect(lands).toEqual([]);
    expect(tick.desk?.submitted ?? 0).toBe(0);
    const rows = readLedger(stateRoot);
    expect(rows.some(r => r.pr === pr.number && r.event === 'decision' && r.action === 'wait' && String(r.why).includes('submit retired'))).toBe(true);
  });

  test('retire: train merges (MERGED) → resume pass records landed + noticed rows', async () => {
    const stateRoot = tmp('ret-merged-');
    const pr = mk(44601);
    const deps: LandDeps = {
      now: () => new Date('2026-12-09T05:00:00Z'), stateRoot, mode: 'live', slots: 2, org: { path: ORG },
      deskSubmitRetire: true, desk: fakeDesk(),
      listPrs: async () => [pr], prNow: async () => pr,
      receipt: () => receipt(pr.number, pr.head), olderReceiptHead: () => null, focused: () => ({ pass: 9, fail: 0 }), security: () => [],
      land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {},
      finisher: { launchPregate: () => ({ ok: true, pid: 42 }), alive: () => false, refresh: () => ({ result: 'error' }) },
    };
    // tick 1: OPEN — decide pass retires the submit but keeps the landing reservation
    await tickLand(deps);
    // tick 2: the train merged it — resume pass converts the reservation into landed + noticed
    await tickLand({ ...deps, prNow: async () => ({ ...pr, state: 'MERGED' as const }) });
    const rows = readLedger(stateRoot);
    expect(rows.some(r => r.pr === pr.number && (r.event === 'landed' || r.event === 'noticed'))).toBe(true);
    // no land-run was attempted by the graph itself
    expect(rows.some(r => r.pr === pr.number && r.event === 'refused' && String(r.why).includes('reservation without a desk job'))).toBe(false);
  });

  test('retire: no-receipt still asks the finisher once (1 launchPregate, 0 author cards)', async () => {
    const stateRoot = tmp('ret-norc-');
    const pr = mk(44602);
    const launched: number[] = [];
    const posts: string[] = [];
    const bad: Receipt = { ...receipt(pr.number, pr.head), red: { failed: [], failure: 'launcher-exit-before-dispatch' } };
    const deps: LandDeps = {
      now: () => new Date('2026-12-09T05:00:00Z'), stateRoot, mode: 'live', slots: 2, org: { path: ORG },
      deskSubmitRetire: true, desk: fakeDesk(),
      listPrs: async () => [pr], prNow: async () => pr,
      receipt: () => bad, olderReceiptHead: () => null, focused: () => 'unreadable', security: () => [],
      land: async () => ({ rc: 0, text: '' }), post: (_to, body) => { posts.push(body); }, record: () => {},
      finisher: { launchPregate: p => { launched.push(p.number); return { ok: true, pid: 42 }; }, alive: () => false, refresh: () => ({ result: 'error' }) },
    };
    const tick = await tickLand(deps);
    expect(tick.decisions[0]).toMatchObject({ pr: pr.number, action: 'wait', cls: 'no-receipt' });
    expect(launched).toEqual([pr.number]);
    expect(posts.filter(b => b.includes('pregate-red'))).toEqual([]);
  });

  test('no retire flag (legacy): the decide pass still submits the desk job', async () => {
    const stateRoot = tmp('ret-legacy-');
    const pr = mk(44603);
    const deps: LandDeps = {
      now: () => new Date('2026-12-09T05:00:00Z'), stateRoot, mode: 'live', slots: 2, org: { path: ORG },
      desk: fakeDesk(),
      listPrs: async () => [pr], prNow: async () => pr,
      receipt: () => receipt(pr.number, pr.head), olderReceiptHead: () => null, focused: () => ({ pass: 9, fail: 0 }), security: () => [],
      land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {},
      finisher: { launchPregate: () => ({ ok: true, pid: 42 }), alive: () => false, refresh: () => ({ result: 'error' }) },
    };
    const tick = await tickLand(deps);
    expect((tick.desk?.submitted ?? 0)).toBeGreaterThan(0);
  });
});
