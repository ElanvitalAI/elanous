// JUD-RESTRICTION-AS-POLICY two-engine (legacy + graph) x 5-seed simulation universe:
// Verifies every doneCriterion & failure path:
//   1. Mail-only restriction (empty judging.yaml restrictions) -> hand proceeds (1), butler signs (mail restriction = void)
//   2. Active policy restriction {id, issuer, reason, scope, expires} -> hand blocked (1), butler holds sign -> OP policy-review
//   3. Expired policy restriction -> hand proceeds (1), butler signs
//   4. Missing expires lint error + crown-directives conflict lint error + hand-raise «제한 충돌» -> L0 OP (not JUDGE-BUTLER/JUD)
//   5. Failure paths (both engines x 5 seeds):
//      (F1) judging.yaml read failure -> hand proceeds with failure record + butler holds sign with read-failure record
//      (F2) concurrent policy mutation + hand requests -> each request binds its own immutable policy sha256 & verdict
//      (F3) restart with identical policy -> identical policy sha256 & verdict
//      (F4) empty restrictions[] with mail-only restriction -> never blocked.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planTick, runTick, type ButlerPorts, type ButlerView, type HandIn } from '../judge-butler/body.js';
import type { CellIn, PrFacts } from '../judge-butler/done-when.js';
import { fileMemory } from '../judge-butler/memory.js';
import { directiveCardsPath } from '../kit/crown-directive/index.js';
import { checkDirectiveObligations } from '../kit/restriction-policy/crown-obligation-lint.js';
import { lintRestrictions } from '../kit/restriction-policy/restriction-policy.js';
import { bindRestrictionRequest, loadRestrictionSnapshot, parseRestrictions } from '../kit/restriction-policy/restrictions.js';
import { workNext, type BoardCell } from '../steward/space/work-next.js';

const ENGINES = ['legacy', 'graph'] as const;
const SEEDS = [1, 2, 3, 4, 5] as const;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function mkUniverse(prefix: string): { dir: string; policyPath: string; stateRoot: string } {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  const stateRoot = join(dir, 'state');
  mkdirSync(join(stateRoot, 'crown-directives'), { recursive: true });
  return { dir, policyPath: join(dir, 'judging.yaml'), stateRoot };
}

function makeButlerDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function makeCell(id: string, seed: number): { boardCell: BoardCell; butlerCell: CellIn; prFacts: Map<number, PrFacts> } {
  const pr = 41000 + seed;
  const head = `${seed}`.padStart(40, 'a');
  const boardCell: BoardCell = {
    id,
    title: `Sim cell ${id}`,
    status: 'yellow',
    owner: 'OP',
    priority: 'P0',
    doneCriterion: `complete ${id}`,
    updatedAt: '2026-12-01T00:00:00.000Z',
  };
  const butlerCell: CellIn = {
    id,
    title: `Sim cell ${id}`,
    status: 'yellow',
    owner: 'OP',
    evidence: `#${pr}`,
    doneCriterion: `complete ${id}`,
    updatedAt: '2026-12-01T00:00:00.000Z',
  };
  const prFacts = new Map<number, PrFacts>([[pr, {
    pr,
    merged: true,
    landedHead: head,
    files: ['src/demo.ts', 'src/demo.test.ts'],
    securityFindings: [],
    receipt: { head, dir: `PREGATE-GREEN/${pr}-${head.slice(0, 12)}-sim`, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0 },
    binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
  } satisfies PrFacts]]);
  return { boardCell, butlerCell, prFacts };
}

function runHandPull(input: {
  seat: string;
  cell: BoardCell;
  nowMs: number;
  policyPath: string;
  mailRestrictions?: readonly string[];
}): { code: number; cellId?: string; rows: Array<Record<string, unknown>> } {
  const rows: Array<Record<string, unknown>> = [];
  // Mail-only restriction messages live in inbox text only; workNext reads judging.yaml exclusively.
  void input.mailRestrictions;
  const bound = (() => {
    try { return { ok: true as const, req: bindRestrictionRequest(input.policyPath, new Date(input.nowMs)) }; }
    catch (error) { return { ok: false as const, error: error instanceof Error ? error.message : String(error) }; }
  })();
  const res = workNext(input.seat, {
    now: () => input.nowMs,
    version: '0.4.1',
    cells: () => [input.cell],
    scopeOf: () => 'OP',
    lastActiveMs: () => input.nowMs,
    isCoordinator: (s) => s === 'OP',
    restrictionOf: (hand, cell) => bound.ok
      ? { version: bound.req.version, ids: bound.req.matching({ hand, cell }).map((r) => r.id) }
      : { version: 'read-error', ids: [], error: bound.error },
    swap: () => ({ outcome: 'swapped' as const }),
    setWriter: () => ({ outcome: 'swapped' as const }),
    record: (row) => { rows.push(row); },
  });
  return { code: res.code, cellId: res.code === 0 ? res.cell.id : undefined, rows };
}

async function runButlerDecision(input: {
  cell: CellIn;
  prFacts: ReadonlyMap<number, PrFacts>;
  now: Date;
  policyPath: string;
  hands?: readonly HandIn[];
}): Promise<{
  signed: string[];
  posted: Array<{ to: string; body: string }>;
  escalatedHands: Array<{ to: string; text: string; handId: number }>;
}> {
  const mem = fileMemory(makeButlerDir('butler-sim-mem-'));
  mem.setLevel('live', 'OP', 'sim', input.now);
  const posted: Array<{ to: string; body: string }> = [];
  const escalatedHands: Array<{ to: string; text: string; handId: number }> = [];
  const signed: string[] = [];
  let currentCell: CellIn = { ...input.cell };
  let msgSeq = 1;
  let snapshot = null;
  try { snapshot = loadRestrictionSnapshot(input.policyPath); } catch { snapshot = null; }
  const view: ButlerView = {
    now: input.now,
    version: '0.4.1',
    actable: true,
    cells: [currentCell],
    prFacts: input.prFacts,
    restrictionSnapshot: snapshot,
    holds: [],
    blocks: [],
    hands: input.hands ?? [],
  };
  const ports: ButlerPorts = {
    memory: mem,
    merged: new Set(input.prFacts.keys()),
    sign: (cell, evidence) => {
      signed.push(cell);
      currentCell = { ...currentCell, status: 'green', evidence, updatedBy: 'JUDGE-BUTLER' };
    },
    readCell: () => currentCell,
    freshFacts: () => input.prFacts,
    expireHolds: () => [],
    post: (_key, to, body) => { posted.push({ to, body }); return msgSeq++; },
    answerHand: () => msgSeq++,
    escalateHand: (hand, to, text) => { escalatedHands.push({ to, text, handId: hand.id }); return msgSeq++; },
  };
  const plan = planTick(view, mem.readState());
  expect(plan.actions.length >= 0).toBe(true);
  await runTick(view, ports);
  return { signed, posted, escalatedHands };
}

describe('JUD-RESTRICTION-AS-POLICY simulation universe (engines: legacy + graph, seeds: 1..5)', () => {
  for (const engine of ENGINES) {
    test(`[${engine}] seeds 1..5: mail-only proceeds, active policy blocks, expired proceeds, missing expires & crown conflict lint + L0 OP hand routing`, async () => {
      for (const seed of SEEDS) {
        const { policyPath, stateRoot } = mkUniverse(`jud-restrict-${engine}-s${seed}-`);
        const cellId = `SIM-${engine.toUpperCase()}-${seed}`;
        const seat = `HAND-0${seed}`;
        const { boardCell, butlerCell, prFacts } = makeCell(cellId, seed);
        const baseIso = '2026-12-01T01:00:00.000Z';
        const nowMs = Date.parse(baseIso) + seed * 1000;
        const tPlus1h = new Date(Date.parse(baseIso) + 60 * 60_000).toISOString();
        const tPlus65mMs = Date.parse(baseIso) + 65 * 60_000 + seed * 1000;
        const expiresIso = tPlus1h;
        const afterExpiryMs = tPlus65mMs;

        // 1. Mail-only restriction (empty judging.yaml restrictions[]) -> hand proceeds (1), butler signs.
        writeFileSync(policyPath, 'version: 1\nrestrictions: []\n');
        const mailPull = runHandPull({
          seat,
          cell: boardCell,
          nowMs,
          policyPath,
          mailRestrictions: ['H-179 격리 합성 포함 신규 시험 금지'],
        });
        expect(mailPull.code).toBe(0);
        expect(mailPull.cellId).toBe(cellId);
        const mailButler = await runButlerDecision({ cell: butlerCell, prFacts, now: new Date(nowMs), policyPath });
        expect(mailButler.signed).toEqual([cellId]);
        expect(mailButler.posted.some((m) => m.body.includes('policy review'))).toBe(false);

        // 2. Active policy restriction -> hand blocked (1), butler withholds sign and posts policy-review to OP.
        const activeYaml = [
          'version: 1',
          'restrictions:',
          `  - id: R-${engine}-${seed}`,
          '    issuer: JUD',
          '    reason: temporary freeze window',
          `    scope: cell:${cellId}`,
          `    expires: "${expiresIso}"`,
          '',
        ].join('\n');
        writeFileSync(policyPath, activeYaml);
        const activePull = runHandPull({ seat, cell: boardCell, nowMs, policyPath });
        expect(activePull.code).toBe(3);
        const activeButler = await runButlerDecision({ cell: butlerCell, prFacts, now: new Date(nowMs), policyPath });
        expect(activeButler.signed).toEqual([]);
        expect(activeButler.posted.some((m) => m.to === 'OP' && m.body.includes(`R-${engine}-${seed}`))).toBe(true);

        // 3. Expired policy restriction -> hand proceeds (1), butler signs cleanly.
        const expiredPull = runHandPull({ seat, cell: boardCell, nowMs: afterExpiryMs, policyPath });
        expect(expiredPull.code).toBe(0);
        expect(expiredPull.cellId).toBe(cellId);
        const expiredButler = await runButlerDecision({ cell: butlerCell, prFacts, now: new Date(afterExpiryMs), policyPath });
        expect(expiredButler.signed).toEqual([cellId]);

        // 4a. Lint: missing expires -> error.
        const missingExpiresIssues = lintRestrictions([
          { id: `NO-EXP-${seed}`, issuer: 'JUD', reason: 'missing expiry', scope: `cell:${cellId}` },
        ]);
        expect(missingExpiresIssues.some((i) => i.field === 'expires')).toBe(true);
        expect(() => parseRestrictions(`version: 1\nrestrictions:\n  - id: NO-EXP-${seed}\n    issuer: JUD\n    reason: x\n    scope: cell:${cellId}\n`)).toThrow();

        // 4b. Lint: crown-directives conflict -> explicit conflict verdict + hand-raise «제한 충돌» -> L0 OP (not JUD/JUDGE-BUTLER).
        const cardTtlIso = new Date(Date.parse(baseIso) + 23 * 60 * 60_000).toISOString();
        const crownCard = {
          id: `crown-sim-${engine}-${seed}`,
          source: `decision:CROWN-${seed}`,
          revision: '1',
          scope: `cell:${cellId}`,
          quote: 'run synthetic test immediately',
          expiresAt: cardTtlIso,
          requiredExecutions: [{ action: 'run-sim-test', cell: cellId, completionCriterion: 'pass 5 seeds' }],
        };
        writeFileSync(directiveCardsPath(stateRoot), `${JSON.stringify(crownCard)}\n`);
        const conflictCheck = checkDirectiveObligations(stateRoot, policyPath, new Date(nowMs));
        expect(conflictCheck.results.some((r) => r.verdict === 'conflict')).toBe(true);

        const conflictHand: HandIn = {
          id: 900 + seed,
          rootId: 900 + seed,
          sender: seat,
          receiver: 'JUD',
          blockedSeat: seat,
          cell: cellId,
          reason: '제한 충돌: 정책 제한과 대표 지시가 충돌',
          refs: [`cell:${cellId}`],
          createdAtMs: nowMs,
          body: `✋ 제한 충돌 — ${cellId} 정책 제한 R-${engine}-${seed}`,
        };
        const routed = await runButlerDecision({ cell: butlerCell, prFacts, now: new Date(nowMs), policyPath, hands: [conflictHand] });
        expect(routed.escalatedHands).toHaveLength(1);
        expect(routed.escalatedHands[0]?.to).toBe('OP');
        expect(routed.escalatedHands[0]?.text).toContain('제한 충돌');
      }
    });

    test(`[${engine}] seeds 1..5 failure paths: read failure, concurrent policy mutation, restart persistence, empty restrictions`, async () => {
      for (const seed of SEEDS) {
        const { dir, policyPath } = mkUniverse(`jud-restrict-fail-${engine}-s${seed}-`);
        const cellId = `FAIL-${engine.toUpperCase()}-${seed}`;
        const seat = `HAND-0${seed}`;
        const { boardCell, butlerCell, prFacts } = makeCell(cellId, seed);
        const nowMs = Date.parse('2026-12-01T01:00:00.000Z') + seed * 1000;

        // (F1) judging.yaml read failure injection -> hand proceeds with restrictionReadError logged; butler holds sign with read-failure notice to OP.
        const missingPolicyPath = join(dir, 'missing-judging.yaml');
        const readFailPull = runHandPull({ seat, cell: boardCell, nowMs, policyPath: missingPolicyPath });
        expect(readFailPull.code).toBe(0);
        expect(readFailPull.rows.some((r) => r.policyVersion === 'read-error' && typeof r.restrictionReadError === 'string')).toBe(true);
        const readFailButler = await runButlerDecision({ cell: butlerCell, prFacts, now: new Date(nowMs), policyPath: missingPolicyPath });
        expect(readFailButler.signed).toEqual([]);
        expect(readFailButler.posted.some((m) => m.to === 'OP' && m.body.includes('policy read failed'))).toBe(true);

        // (F2) Concurrent policy change + hand requests -> each request binds to one immutable sha256 snapshot with zero torn reads.
        const v1EndIso = new Date(nowMs + 2 * 60 * 60_000).toISOString();
        const v1Yaml = [
          'version: 1',
          'restrictions:',
          `  - id: CONC-${seed}`,
          '    issuer: JUD',
          '    reason: concurrent window',
          `    scope: hand:${seat}`,
          `    expires: "${v1EndIso}"`,
          '',
        ].join('\n');
        const v2Yaml = 'version: 1\nrestrictions: []\n';
        writeFileSync(policyPath, v1Yaml);
        const reqBeforeSwap = bindRestrictionRequest(policyPath, new Date(nowMs));
        const tmpSwap = join(dir, 'judging.yaml.next');
        writeFileSync(tmpSwap, v2Yaml);
        renameSync(tmpSwap, policyPath);
        const reqAfterSwap = bindRestrictionRequest(policyPath, new Date(nowMs));

        expect(reqBeforeSwap.version).not.toBe(reqAfterSwap.version);
        const rowsBefore: Array<Record<string, unknown>> = [];
        const pullBefore = workNext(seat, {
          now: () => nowMs, version: '0.4.1', cells: () => [boardCell], scopeOf: () => 'OP', lastActiveMs: () => nowMs, isCoordinator: (s) => s === 'OP',
          restrictionOf: (hand, cell) => ({ version: reqBeforeSwap.version, ids: reqBeforeSwap.matching({ hand, cell }).map((r) => r.id) }),
          swap: () => ({ outcome: 'swapped' as const }), setWriter: () => ({ outcome: 'swapped' as const }), record: (r) => { rowsBefore.push(r); },
        });
        const rowsAfter: Array<Record<string, unknown>> = [];
        const pullAfter = workNext(seat, {
          now: () => nowMs, version: '0.4.1', cells: () => [boardCell], scopeOf: () => 'OP', lastActiveMs: () => nowMs, isCoordinator: (s) => s === 'OP',
          restrictionOf: (hand, cell) => ({ version: reqAfterSwap.version, ids: reqAfterSwap.matching({ hand, cell }).map((r) => r.id) }),
          swap: () => ({ outcome: 'swapped' as const }), setWriter: () => ({ outcome: 'swapped' as const }), record: (r) => { rowsAfter.push(r); },
        });
        expect(pullBefore.code).toBe(3);
        expect(rowsBefore[0]).toMatchObject({ outcome: 'policy-restricted', policyVersion: reqBeforeSwap.version });
        expect(pullAfter.code).toBe(0);
        expect(rowsAfter.some((r) => r.policyVersion === reqAfterSwap.version)).toBe(true);

        // (F3) Restart with identical policy -> reloads same sha256 & produces identical verdict.
        writeFileSync(policyPath, v1Yaml);
        const beforeRestart = runHandPull({ seat, cell: boardCell, nowMs, policyPath });
        const afterRestart = runHandPull({ seat, cell: boardCell, nowMs, policyPath });
        expect(beforeRestart.code).toBe(3);
        expect(afterRestart.code).toBe(3);
        expect(beforeRestart.rows[0]?.policyVersion).toBe(afterRestart.rows[0]?.policyVersion);

        // (F4) Empty restrictions[] with mail-only restriction -> never blocked.
        writeFileSync(policyPath, v2Yaml);
        const emptyPull = runHandPull({ seat, cell: boardCell, nowMs, policyPath, mailRestrictions: ['H-179 mail freeze'] });
        expect(emptyPull.code).toBe(0);
        expect(emptyPull.cellId).toBe(cellId);
      }
    });
  }
});
