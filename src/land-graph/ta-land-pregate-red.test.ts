// TA-LAND-LAND-PREGATE-RED — upstream structural repairs for repeated land:pregate-red:
// 1. autofix.redRaw reads <step>.raw from PREGATE_RED_KEPT timestamped sibling archives (<dir>-<HHMMSS>/red.tar)
//    so mechanical rules-and-ratchets / diff-check REDs no longer fail closed with "raw log unreadable".
// 2. redVerdict + decide + finisher treat pre-dispatch launcher exits (launcher-exit-before-dispatch) as retryable
//    infra (no-receipt → finisher pregate), not author pregate-red cards.
// 3. extractLandRefusalDeaths filters launcher-exit-before-dispatch noise and finisher-healed merge-main=1 conflicts
//    on PRs that subsequently landed, while faithfully keeping real unlanded/semantic pregate-red deaths.
import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planAutofix, redRaw } from './autofix.js';
import { classifyLandExit, decide, tickLand, type Facts, type LandDeps, type LedgerRow, type PrInfo, type Receipt } from './land-graph.js';
import { extractLandRefusalDeaths } from './refusal-deaths.js';
import { isHealablePregateMergeMain, isLauncherInfraFailure, redVerdict } from './red-receipt.js';

const dirs: string[] = [];
const tmp = (prefix: string): string => { const d = mkdtempSync(join(tmpdir(), prefix)); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const ORG = join(mkdtempSync(join(tmpdir(), 'tpr-org-')), 'federation.yaml');
writeFileSync(ORG, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
const hx = (n: number, c = 'a') => `${String(n).padStart(6, '0')}${c.repeat(34)}`;
const mk = (n: number, o: Partial<PrInfo> = {}): PrInfo => ({ number: n, head: hx(n), base: 'main', draft: false, state: 'OPEN', title: `pr ${n}`, author: 'UX', files: [`src/f${n}.ts`], headRef: `b${n}`, createdAt: '2026-12-01T01:00:00Z', ...o });
const rc = (pr: number, head: string, o: Partial<Receipt> = {}): Receipt => ({ dir: `/r/${pr}-${head.slice(0, 12)}-lanehost`, head, host: 'lanehost', focused: [`src/f${pr}.test.ts`], rawDir: '', focusedExit: 0, ...o });

const NUMGUARD_RAW = [
  '- []',
  '+ [',
  '+   "numeric-bound: const maxRetries = 4;",',
  '+ ]',
  '(fail) 게이트 자기검증 — 검사기가 실제로 «문다» > NUMGUARD — diff 상한과 src/apps/scripts/test 전체 예외 원장을 검사한다 [1200.00ms]',
].join('\n');

function writeRedTar(targetDir: string, entries: Record<string, string>): void {
  const stage = tmp('tpr-tar-stage-');
  const names: string[] = [];
  for (const [name, content] of Object.entries(entries)) {
    writeFileSync(join(stage, name), content);
    names.push(name);
  }
  const t = spawnSync('tar', ['cf', join(targetDir, 'red.tar'), ...names], { cwd: stage, env: { ...process.env, COPYFILE_DISABLE: '1' } });
  if (t.status !== 0) throw new Error(`tar failed: ${t.stderr}`);
}

describe('TA-LAND-LAND-PREGATE-RED upstream fixes', () => {
  test('redRaw resolves <step>.raw from PREGATE_RED_KEPT timestamped sibling archive (<dir>-HHMMSS/red.tar) and prefers newest', () => {
    const parent = tmp('tpr-red-');
    const baseDir = join(parent, '41316-941e57cb10cd-lanehost');
    const olderSibling = join(parent, '41316-941e57cb10cd-lanehost-135516');
    const newerSibling = join(parent, '41316-941e57cb10cd-lanehost-142209');
    const unrelatedSibling = join(parent, '41316-941e57cb10cd-lanehost-notes');
    mkdirSync(baseDir);
    mkdirSync(olderSibling);
    mkdirSync(newerSibling);
    mkdirSync(unrelatedSibling);
    writeFileSync(join(baseDir, 'receipt.json'), '{}');
    writeRedTar(olderSibling, { 'rules-and-ratchets.raw': 'stale-log\n' });
    writeRedTar(newerSibling, { 'rules-and-ratchets.raw': NUMGUARD_RAW });
    writeFileSync(join(unrelatedSibling, 'rules-and-ratchets.raw'), 'wrong-sibling\n');
    const oldTime = new Date('2026-12-01T04:55:16Z');
    const newTime = new Date('2026-12-01T05:22:09Z');
    utimesSync(olderSibling, oldTime, oldTime);
    utimesSync(newerSibling, newTime, newTime);

    const raw = redRaw(baseDir, 'rules-and-ratchets');
    expect(raw).toBe(NUMGUARD_RAW);
    expect(planAutofix([{ step: 'rules-and-ratchets', text: raw }])).toEqual({
      items: [{ kind: 'numguard', text: 'const maxRetries = 4;' }],
      semantic: [],
    });
    expect(redRaw(baseDir, 'nonexistent-step')).toBeNull();
  });

  test('launcher-exit-before-dispatch classifies as launcher-infra → wait no-receipt + finisher pregate retry (0 author pregate-red cards)', async () => {
    const infraReceipt = rc(41229, hx(41229), { red: { failed: [], failure: 'launcher-exit-before-dispatch' } });
    expect(redVerdict(infraReceipt)).toEqual({ kind: 'launcher-infra', tscTimeout: false, focusedRed: false, other: [] });
    // Unknown empty-step failure still fails closed as other → pregate-red.
    expect(redVerdict({ red: { failed: [], failure: 'unexpected-fault' } })?.kind).toBe('other');

    const pr = mk(41229);
    const facts: Facts = { org: { path: ORG }, pr, receipt: infraReceipt, olderReceiptHead: null, focused: null, hold: null, security: [], landedBefore: false };
    const dec = decide(facts);
    expect([dec.action, dec.cls]).toEqual(['wait', 'no-receipt']);
    expect(dec.why).toContain('launcher-exit-before-dispatch');

    const stateRoot = tmp('tpr-tick-');
    const posts: string[] = [];
    const launched: number[] = [];
    const deps: LandDeps = {
      now: () => new Date('2026-12-01T05:00:00Z'), stateRoot, mode: 'live', slots: 2, org: { path: ORG },
      listPrs: async () => [pr], prNow: async () => pr,
      receipt: () => infraReceipt, olderReceiptHead: () => null, focused: () => 'unreadable', security: () => [],
      land: async () => ({ rc: 0, text: '' }),
      post: (to, body) => { posts.push(`${to} ${body}`); },
      record: () => {},
      finisher: { launchPregate: (p) => { launched.push(p.number); return { ok: true, pid: 42 }; }, alive: () => false, refresh: () => ({ result: 'error' }) },
    };
    const tick = await tickLand(deps);
    expect(tick.decisions[0]).toMatchObject({ pr: 41229, action: 'wait', cls: 'no-receipt', next: { owner: 'land-graph', action: 'finisher pregate' } });
    expect(launched).toEqual([41229]);
    expect(posts.filter(p => p.includes('pregate-red'))).toEqual([]);
  });

  test('infra-error-only RED is unmeasured and schedules finisher pregate instead of main pregate-red', async () => {
    const infraReceipt = rc(41230, hx(41230), { red: { failed: [{ name: 'infra-error', exit: 1 }] } });
    expect(redVerdict(infraReceipt)?.kind).toBe('infra-only');
    const pr = mk(41230);
    const facts: Facts = { org: { path: ORG }, pr, receipt: infraReceipt, olderReceiptHead: null, focused: null, hold: null, security: [], landedBefore: false };
    const dec = decide(facts);
    expect([dec.action, dec.cls]).toEqual(['wait', 'no-receipt']);
    expect(dec.why).toContain('infra-error');

    const stateRoot = tmp('tpr-infra-');
    const launched: number[] = [];
    const deps: LandDeps = {
      now: () => new Date('2026-12-01T05:00:00Z'), stateRoot, mode: 'live', slots: 2, org: { path: ORG },
      listPrs: async () => [pr], prNow: async () => pr,
      receipt: () => infraReceipt, olderReceiptHead: () => null, focused: () => 'unreadable', security: () => [],
      land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {},
      finisher: { launchPregate: (p) => { launched.push(p.number); return { ok: true, pid: 42 }; }, alive: () => false, refresh: () => ({ result: 'error' }) },
    };
    const tick = await tickLand(deps);
    expect(tick.decisions[0]).toMatchObject({ pr: 41230, action: 'wait', cls: 'no-receipt', next: { owner: 'land-graph', action: 'finisher pregate' } });
    expect(launched).toEqual([41230]);
  });

  test('extractLandRefusalDeaths filters launcher-exit-before-dispatch and finisher-healed merge-main=1 while keeping real pregate-red deaths', () => {
    expect(isLauncherInfraFailure('pregate RED: no failed step recorded (launcher-exit-before-dispatch)')).toBe(true);
    expect(isLauncherInfraFailure('pregate RED: changed-tsc=1')).toBe(false);
    expect(isHealablePregateMergeMain('pregate RED: merge-main=1')).toBe(true);
    expect(isHealablePregateMergeMain('pregate RED: merge-main=1, changed-tsc=1')).toBe(false);

    const since = Date.parse('2026-11-30T00:00:00Z');
    const rows: LedgerRow[] = [
      // Pre-dispatch launcher crash → infra noise, filtered out
      { at: '2026-12-01T01:50:36Z', pr: 41229, head: hx(41229), mode: 'live', event: 'decision', action: 'refuse', cls: 'pregate-red', why: 'pregate RED: no failed step recorded (launcher-exit-before-dispatch)' },
      // Transient pregate merge-main=1 on a PR that subsequently landed via finisher refresh → filtered out
      { at: '2026-12-01T04:54:19Z', pr: 41316, head: hx(41316, 'a'), mode: 'live', event: 'decision', action: 'refuse', cls: 'pregate-red', why: 'pregate RED: merge-main=1' },
      { at: '2026-12-01T05:10:00Z', pr: 41316, head: hx(41316, 'b'), mode: 'live', event: 'landed', why: 'ok' },
      // Unlanded pregate merge-main=1 → still counted
      { at: '2026-12-01T04:55:00Z', pr: 41317, head: hx(41317), mode: 'live', event: 'decision', action: 'refuse', cls: 'pregate-red', why: 'pregate RED: merge-main=1' },
      // Real semantic changed-tsc=1 even if PR later landed → still counted
      { at: '2026-12-01T04:54:19Z', pr: 41243, head: hx(41243, 'a'), mode: 'live', event: 'decision', action: 'refuse', cls: 'pregate-red', why: 'pregate RED: changed-tsc=1' },
      { at: '2026-12-01T05:20:00Z', pr: 41243, head: hx(41243, 'b'), mode: 'live', event: 'landed', why: 'ok' },
    ];
    const { deaths } = extractLandRefusalDeaths(rows, since, classifyLandExit);
    expect(deaths.map(d => [d.ref, d.cls, d.text])).toEqual([
      ['pr:41317', 'pregate-red', 'pregate RED: merge-main=1'],
      ['pr:41243', 'pregate-red', 'pregate RED: changed-tsc=1'],
    ]);
  });
});
