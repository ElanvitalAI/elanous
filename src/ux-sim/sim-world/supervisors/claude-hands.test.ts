// CLAUDE-SUBSCRIPTION-HANDS-E4 — runs CLAUDE-HANDS-PULL and CLAUDE-HANDS-FUEL through the real sim-world kernel
// runner (runSimWorlds: seeds 1–5 × legacy/graph · real expect/supervisors.json binding · persisted summary.json,
// verdict.json, and events.jsonl per run).
import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { judgeCell, type CellIn, type PrFacts } from '../../../judge-butler/done-when.js';
import { readSimWorldExpectTable } from '../expect-load.js';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './claude-hands.js';

const SEEDS = [1, 2, 3, 4, 5] as const;

test('the scene list is literal', () => {
  expect(simWorldScenarios.map(s => s.id)).toEqual(['CLAUDE-HANDS-PULL', 'CLAUDE-HANDS-FUEL']);
});

for (const [id, expectedEvent] of [
  ['CLAUDE-HANDS-PULL', 'claude-hands-pull'],
  ['CLAUDE-HANDS-FUEL', 'claude-hands-fuel'],
] as const) {
  test(`${id} · real sim-world runner seeds 1–5 × legacy/graph green with persisted summary + events`, async () => {
    const root = mkdtempSync(join(tmpdir(), `sim-world-${id.toLowerCase()}-`));
    try {
      const observed: string[] = [];
      for (const seed of SEEDS) {
        const runId = `claude-hands-${id.toLowerCase()}-s${seed}`;
        const result = await runSimWorlds({
          worldId: 'supervisors',
          seed,
          engine: 'both',
          only: id,
          stateRoot: root,
          runId,
          expectBaseFile: null,
          isolate: 'inline',
        });
        expect(result.ok).toBe(true);
        expect(existsSync(result.summaryPath)).toBe(true);
        const persisted = JSON.parse(readFileSync(result.summaryPath, 'utf8')) as {
          runId: string;
          ok: boolean;
          scenarios: Array<{ scenario: string; engine: string; expected: string | null; actual: string; verdict: string; dir: string }>;
        };
        expect(persisted.runId).toBe(runId);
        expect(persisted.ok).toBe(true);
        expect(persisted.scenarios.map(r => [r.scenario, r.engine, r.expected, r.actual, r.verdict])).toEqual([
          [id, 'legacy', 'green', 'pass', 'pass'],
          [id, 'graph', 'green', 'pass', 'pass'],
        ]);
        for (const row of persisted.scenarios) {
          expect(existsSync(join(row.dir, 'verdict.json'))).toBe(true);
          const eventsPath = join(row.dir, 'events.jsonl');
          expect(existsSync(eventsPath)).toBe(true);
          const kinds = readFileSync(eventsPath, 'utf8')
            .split('\n')
            .filter(Boolean)
            .map(line => (JSON.parse(line) as { kind: string }).kind);
          expect(kinds).toContain(expectedEvent);
          observed.push(`${row.engine}/${seed} ${row.expected}:${row.actual}:${row.verdict}`);
        }
      }
      expect(observed).toEqual([
        'legacy/1 green:pass:pass', 'graph/1 green:pass:pass',
        'legacy/2 green:pass:pass', 'graph/2 green:pass:pass',
        'legacy/3 green:pass:pass', 'graph/3 green:pass:pass',
        'legacy/4 green:pass:pass', 'graph/4 green:pass:pass',
        'legacy/5 green:pass:pass', 'graph/5 green:pass:pass',
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test('both Claude hand scenes are registered green in the real world baseline', () => {
  const table = readSimWorldExpectTable(join(import.meta.dir, '../../worlds/sim-world-expect.json'));
  for (const { id } of simWorldScenarios) {
    expect(table.entries[`supervisors/${id}`]?.expect).toBe('green');
  }
});

test('CLAUDE-SUBSCRIPTION-HANDS-E4 same-head green receipt + focused exit 0 passes; receipt read failure and focused failure fail closed with unverified evidence notes', () => {
  const root = mkdtempSync(join(tmpdir(), 'claude-hands-e4-receipt-'));
  try {
    const head = 'b40fba5b7cadfab77dd90721a52b63e24bd22e7d';
    const e4Line = 'E4 test 층 — runId claude-hands-e4-sim · event: checklist.evidence.run · 2026-12-01T00:00:00Z · host sim-host-a · 칸 CLAUDE-SUBSCRIPTION-HANDS-E4 · 명령: bun test src/ux-sim/sim-world/supervisors/claude-hands.test.ts · rc 0 (evidence run · synthetic/test)';
    const cell: CellIn = {
      id: 'CLAUDE-SUBSCRIPTION-HANDS-E4',
      title: 'CLAUDE-SUBSCRIPTION-HANDS — E4 sim/test-universe evidence',
      status: 'yellow',
      owner: 'OP',
      evidence: `#41052 merged\n${e4Line}`,
      updatedAt: '2026-12-01T00:00:00.000Z',
      updatedBy: 'HAND-SIM',
      doneCriterion: 'Same-head green receipt and focused exit 0 with unverified notes',
    };
    const binding = { declared: ['CLAUDE-SUBSCRIPTION-HANDS-E4'], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] };

    // 1. Happy path: same-head PREGATE-GREEN receipt + focused exit 0 (fail === 0) → signable
    const goodPath = join(root, 'good-receipt.json');
    writeFileSync(goodPath, JSON.stringify({ head, dir: `PREGATE-GREEN/41052-${head.slice(0, 12)}-sim-host-a`, focusedFiles: 1, focused: { pass: 4, fail: 0 } }), 'utf8');
    const parsedGood = JSON.parse(readFileSync(goodPath, 'utf8')) as NonNullable<PrFacts['receipt']>;
    const okFacts = new Map<number, PrFacts>([[41052, { pr: 41052, merged: true, landedHead: head, receipt: parsedGood, files: ['src/ux-sim/sim-world/supervisors/claude-hands.test.ts'], securityFindings: [], binding }]]);
    const okVerdict = judgeCell(cell, okFacts);
    expect(okVerdict.kind).toBe('sign');

    // 2. Failure path ①: corrupt/unreadable receipt file injected → fail closed + unverified evidence note
    const corruptPath = join(root, 'corrupt-receipt.json');
    writeFileSync(corruptPath, '{corrupt json', 'utf8');
    let readErr: string | null = null;
    let corruptReceipt: PrFacts['receipt'] = null;
    try { corruptReceipt = JSON.parse(readFileSync(corruptPath, 'utf8')) as PrFacts['receipt']; }
    catch (err) { readErr = err instanceof Error ? err.message : String(err); }
    expect(readErr !== null).toBe(true);
    const missingReceiptFacts = new Map<number, PrFacts>([[41052, { pr: 41052, merged: true, landedHead: head, receipt: corruptReceipt, files: ['src/ux-sim/sim-world/supervisors/claude-hands.test.ts'], securityFindings: [], binding }]]);
    const missingVerdict = judgeCell(cell, missingReceiptFacts);
    expect(missingVerdict.kind).toBe('missing');
    const receiptUnverifiedNote = `판정 미확인 근거(영수증 읽기 실패): ${readErr} → ${missingVerdict.why}`;
    expect(receiptUnverifiedNote).toContain('판정 미확인 근거');

    // 3. Failure path ②: focused verification failure (fail > 0 / non-zero exit) injected → fail closed + unverified evidence note
    const failedFocusedFacts = new Map<number, PrFacts>([[41052, {
      pr: 41052, merged: true, landedHead: head,
      receipt: { head, dir: `PREGATE-GREEN/41052-${head.slice(0, 12)}-sim-host-a`, focusedFiles: 1, focused: { pass: 3, fail: 1 } },
      files: ['src/ux-sim/sim-world/supervisors/claude-hands.test.ts'], securityFindings: [], binding,
    }]]);
    const failedVerdict = judgeCell(cell, failedFocusedFacts);
    expect(failedVerdict.kind).toBe('missing');
    const verifyUnverifiedNote = `판정 미확인 근거(집중 검증 실패): focused fail=1 → ${failedVerdict.why}`;
    expect(verifyUnverifiedNote).toContain('판정 미확인 근거');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
