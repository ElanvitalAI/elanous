import { preexistingOnly } from '../../land-graph/receipt-rules.js';
import { redVerdict } from '../../land-graph/red-receipt.js';

import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { greenStatusOf, readReceipt, redReceipts } from '../../cli/land-graph-cli.js';
import { pregateLane, scanPregateLane } from '../../loop-agent/bodies/run-lifecycle-shared.js';
import { readReceipts } from '../../steward/space/sources.js';
import {
  appendReceiptRow,
  contractScenesOf,
  findSameHeadPregateReceipt,
  indexPregateReceiptDirs,
  listPregateReceiptDirs,
  pregateEvidenceDir,
  pregateLaneDir,
  readPregateGreenStatus,
  readPregateReceipt,
  readPregateRedReceipts,
  readReceiptRows,
  scanPregateLaneSummaries,
  scanRecentPregateReceipts,
  writePregateReceipt,
} from './index.js';

const temps: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  while (temps.length) {
    const dir = temps.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('kit/receipt (RECEIPT-KIT-ONE)', () => {
  const head = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
  const patchId = '0123456789abcdef0123456789abcdef01234567';
  const pr = 41999;

  test('one receipt written via kit/receipt is read identically by land-graph, judge-butler, throughput, steward, run-lifecycle, and feature-overlap', () => {
    const seatState = makeTempDir('receipt-kit-parity-');
    const nowMs = Date.now();
    const greenLane = pregateLaneDir('PREGATE-GREEN', seatState);
    const writtenDir = join(greenLane, `${pr}-${head.slice(0, 12)}-lane-a`);
    writePregateReceipt(
      writtenDir,
      {
        pr,
        head,
        host: 'lane-a',
        status: 'LIGHT_PASS_NOT_FULL_GATE',
        mode: 'light',
        grade: 'L2',
        minutes: 1.4, // 출처: 내부 문서 `YAML-SYSTEM` §3
        focused: ['src/kit/receipt/index.test.ts'],
        rawDir: '/tmp/sim-raw',
        patchId,
        focusedBaseline: { mine: 0, onMain: 0, newFailures: [] }, // 출처: 내부 문서 `YAML-SYSTEM` §3
        steps: [
          { name: 'rules-and-ratchets', exit: 0 },
          { name: 'focused', exit: 0 },
          { name: 'changed-tsc', exit: 0 },
        ],
      },
      {
        pr,
        head,
        host: 'lane-a',
        status: 'LIGHT_PASS_NOT_FULL_GATE',
        mode: 'light',
        minutes: 1.4, // 출처: 내부 문서 `YAML-SYSTEM` §3
        stages: ['rules-and-ratchets', 'focused', 'changed-tsc'],
      },
    );

    expect(pregateEvidenceDir(seatState)).toBe(join(seatState, 'RES', 'evidence'));
    expect(pregateLane('PREGATE-GREEN', seatState)).toBe(greenLane);

    // 1. kit/receipt direct (used by judge-butler & land-graph)
    const viaKit = findSameHeadPregateReceipt(seatState, pr, head);
    expect(viaKit).not.toBeNull();
    expect(viaKit!.dir).toBe(writtenDir);
    expect(viaKit!.head).toBe(head);
    expect(viaKit!.host).toBe('lane-a');
    expect(viaKit!.focusedExit).toBe(0);
    expect(viaKit!.tscExit).toBe(0);
    expect(viaKit!.patchId).toBe(patchId);
    expect(viaKit!.focusedBaseline).toEqual({ mine: 0, onMain: 0, newFailures: [] }); // 출처: 내부 문서 `YAML-SYSTEM` §3

    // 2. land-graph-cli (readReceipt + greenStatusOf + index)
    const dirs = listPregateReceiptDirs(pr, 'PREGATE-GREEN', seatState);
    expect(dirs).toEqual([writtenDir]);
    expect(indexPregateReceiptDirs(seatState, 'PREGATE-GREEN').get(pr)).toEqual([writtenDir]);
    const viaLand = readReceipt(writtenDir, { expectedPr: pr });
    expect(viaLand).not.toBeNull();
    expect(viaLand!.head).toBe(viaKit!.head);
    expect(viaLand!.host).toBe(viaKit!.host);
    expect(viaLand!.focusedExit).toBe(viaKit!.focusedExit);
    expect(greenStatusOf(dirs, pr, head)).toBe('LIGHT_PASS_NOT_FULL_GATE');
    expect(readPregateGreenStatus(dirs, pr, head)).toBe('LIGHT_PASS_NOT_FULL_GATE');

    // 3. throughput-controller (scanRecentPregateReceipts)
    const viaThroughput = scanRecentPregateReceipts(greenLane, { nowMs, maxAgeMs: 3_600_000 }); // 출처: 내부 문서 `THROUGHPUT-CONTROLLER` (window)
    expect(viaThroughput).toHaveLength(1);
    expect(viaThroughput[0]!.pr).toBe(pr);
    expect(viaThroughput[0]!.head).toBe(head);
    expect(viaThroughput[0]!.host).toBe('lane-a');
    expect(viaThroughput[0]!.hasTscStep).toBe(true);
    expect(viaThroughput[0]!.tscExit).toBe(0);
    expect(viaThroughput[0]!.status).toBe('LIGHT_PASS_NOT_FULL_GATE');

    // 4. steward space sources (readReceipts)
    const viaSteward = readReceipts(greenLane, nowMs);
    expect(viaSteward).toHaveLength(1);
    expect(viaSteward[0]!.pr).toBe(pr);
    expect(viaSteward[0]!.head12).toBe(head.slice(0, 12)); // 출처: 내부 문서 `YAML-SYSTEM` §3
    expect(viaSteward[0]!.host).toBe('lane-a');
    expect(viaSteward[0]!.status).toBe('LIGHT_PASS_NOT_FULL_GATE');

    // 5. run-lifecycle-shared (scanPregateLane)
    const viaLifecycle = scanPregateLane(greenLane, nowMs - 60_000); // 출처: 내부 문서 `LOOP-AGENT-LIFECYCLE`
    expect(viaLifecycle).not.toBeNull();
    expect(viaLifecycle).toHaveLength(1);
    expect(viaLifecycle![0]!.pr).toBe(pr);
    expect(viaLifecycle![0]!.head).toBe(head);
    expect(viaLifecycle![0]!.host).toBe('lane-a');
    expect(viaLifecycle![0]!.status).toBe('LIGHT_PASS_NOT_FULL_GATE');
    expect(viaLifecycle![0]!.stages).toEqual(['rules-and-ratchets', 'focused', 'changed-tsc']);
    expect(scanPregateLaneSummaries(greenLane, nowMs - 60_000)).toEqual(viaLifecycle);
  });

  test('RED receipts carry failed steps and fail closed on PR mismatch or malformed JSON', () => {
    const seatState = makeTempDir('receipt-kit-red-');
    const redDir = join(pregateLaneDir('PREGATE-RED', seatState), `${pr}-${head.slice(0, 12)}-lane-b`);
    writePregateReceipt(redDir, {
      pr,
      head,
      host: 'lane-b',
      status: 'RED',
      failure: 'changed-tsc_RED',
      steps: [
        { name: 'rules-and-ratchets', exit: 0 },
        { name: 'changed-tsc', exit: 124 },
      ],
    });
    const redDirs = listPregateReceiptDirs(pr, 'PREGATE-RED', seatState);
    const viaKit = readPregateRedReceipts(redDirs, head, pr);
    const viaLand = redReceipts(redDirs, head, pr);
    expect(viaKit).toHaveLength(1);
    expect(viaLand).toHaveLength(1);
    expect(viaKit[0]!.red).toEqual({
      failed: [{ name: 'changed-tsc', exit: 124 }],
      failure: 'changed-tsc_RED',
    });
    expect(viaLand[0]!.red).toEqual(viaKit[0]!.red);

    // Mismatched PR fails closed to null
    expect(readPregateReceipt(redDir, { expectedPr: pr + 1 })).toBeNull();

    // Malformed receipt.json fails closed to null
    const badDir = join(pregateLaneDir('PREGATE-GREEN', seatState), `${pr}-${head.slice(0, 12)}-lane-bad`);
    mkdirSync(badDir, { recursive: true });
    writeFileSync(join(badDir, 'receipt.json'), '{not-json');
    expect(readPregateReceipt(badDir, { expectedPr: pr })).toBeNull();
  });

  test('JSONL receipt row writer/reader round-trips rows and skips corrupted lines fail-closed', () => {
    const dir = makeTempDir('receipt-kit-jsonl-');
    const file = join(dir, 'receipts.jsonl');
    appendReceiptRow(file, { kind: 'judgment', pr, head, verdict: 'pass' });
    appendReceiptRow(file, { kind: 'land', pr, head, action: 'land' });
    writeFileSync(file, `${readFileSync(file, 'utf8')}{broken-line\n`);
    const rows = readReceiptRows<{ kind: string; pr: number; head: string }>(file);
    expect(rows).toHaveLength(2);
    expect(rows.map(r => r.kind)).toEqual(['judgment', 'land']);
    expect(readReceiptRows(join(dir, 'missing.jsonl'))).toEqual([]);
  });

  test('life-chain rows retain their goal and own diff identity across head changes', () => {
    const file = join(makeTempDir('receipt-life-chain-'), 'receipts.jsonl');
    const odi = '0123456789abcdef0123456789abcdef01234567';
    for (const [kind, head] of [['contract', 'a'], ['proof', 'b'], ['proof', 'c'], ['land', 'd']]) {
      appendReceiptRow(file, { kind, goal: 'goal-1', pr: 123, odi, head });
    }
    expect(readReceiptRows(file)).toEqual([
      { kind: 'contract', goal: 'goal-1', pr: 123, odi, head: 'a', id: 'contract:01234567:1' },
      { kind: 'proof', goal: 'goal-1', pr: 123, odi, head: 'b', id: 'proof:01234567:1' },
      { kind: 'proof', goal: 'goal-1', pr: 123, odi, head: 'c', id: 'proof:01234567:2' },
      { kind: 'land', goal: 'goal-1', pr: 123, odi, head: 'd', id: 'land:01234567:1' },
    ]);
  });

  test('legacy receipt rows with a goal field remain unchanged', () => {
    const file = join(makeTempDir('receipt-legacy-goal-'), 'receipts.jsonl');
    const row = { kind: 'legacy', goal: 'do something', pr: 1 };
    appendReceiptRow(file, row);
    expect(readReceiptRows(file)).toEqual([row]);
  });

  test('a PR without a contract chains its rows with goal null (review rows of contract-less PRs)', () => {
    const file = join(makeTempDir('receipt-life-null-goal-'), 'receipts.jsonl');
    appendReceiptRow(file, { kind: 'review', goal: null, pr: 1, odi: '0123456789abcdef0123456789abcdef01234567' });
    appendReceiptRow(file, { kind: 'review', goal: null, pr: 1, odi: '0123456789abcdef0123456789abcdef01234567' });
    expect(readReceiptRows<{ id: string; goal: null }>(file).map(row => [row.id, row.goal])).toEqual([['review:01234567:1', null], ['review:01234567:2', null]]);
  });

  test('life-chain identity rejects incomplete and malformed rows without altering the ledger', () => {
    const file = join(makeTempDir('receipt-life-invalid-'), 'receipts.jsonl');
    appendReceiptRow(file, { kind: 'legacy', pr: 1, head: 'old' });
    const before = readFileSync(file, 'utf8');
    expect(() => appendReceiptRow(file, { kind: 'contract', pr: 1, odi: '0123456789abcdef0123456789abcdef01234567' })).toThrow();
    expect(() => appendReceiptRow(file, { kind: 'land', goal: 'g', pr: 1, odi: 'not-a-patch-id' })).toThrow();
    expect(() => appendReceiptRow(file, { kind: 'review', goal: ' ', pr: 1, odi: '0123456789abcdef0123456789abcdef01234567' })).toThrow();
    expect(() => appendReceiptRow(file, { kind: 'land', goal: 'g', pr: 0, odi: '0123456789abcdef0123456789abcdef01234567' })).toThrow();
    expect(readFileSync(file, 'utf8')).toBe(before);
  });

  test('source-copy ratchet: direct RES/evidence/PREGATE-* path builders stay consolidated inside kit/receipt', () => {
    const srcRoot = join(import.meta.dir, '..', '..');
    const directBuilders: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        const st = statSync(full);
        if (st.isDirectory()) {
          if (name === 'ux-sim' || name === 'fixtures') continue;
          walk(full);
          continue;
        }
        if (!name.endsWith('.ts') || name.endsWith('.test.ts')) continue;
        const text = readFileSync(full, 'utf8');
        if (/join\([^)\n]*['"]RES['"][^)\n]*['"]evidence['"][^)\n]*PREGATE-/u.test(text)) {
          directBuilders.push(relative(srcRoot, full));
        }
      }
    };
    walk(srcRoot);
    directBuilders.sort();
    expect(directBuilders).toEqual([
      'commitment/pregate-receipt-dir.ts',
    ]);
  });
});

test('A244 unmeasured main is infra even when head passed', () => {
  const dir = makeTempDir('baseline-infra-');
  const failure = 'FOCUSED_BASELINE_UNMEASURED_baseline-checkout_RED';
  writeFileSync(join(dir, 'receipt.json'), JSON.stringify({
    head: 'a'.repeat(40), status: 'ERROR', failure,
    steps: [{ name: 'focused', exit: 0 }, { name: 'baseline-checkout', exit: 1 }],
  }));
  expect(readPregateReceipt(dir)).toBeNull();
  const receipt = readPregateReceipt(dir, { red: true });
  expect(receipt?.red?.failure).toBe(failure);
  expect(redVerdict(receipt!)?.kind).toBe('infra-only');
});

test('A244 cannot excuse more failures than main measured', () => {
  const baseline = { mine: 1, onMain: 0, newFailures: [] };
  expect(preexistingOnly(baseline)).toBe(false);
});

test('LAND-GATE-REQUIRE-CONTRACT-SCENE: a receipt names the contract-scene verdict and a scene-less head is not green', () => {
  expect(contractScenesOf({})).toBeUndefined();
  expect(contractScenesOf({ contractScenes: { status: 'green' } })).toBe('green');
  expect(contractScenesOf({ coreProof: 'pass', contractScenes: { status: 'none-planned' } })).toBe('green');
  expect(contractScenesOf({ failure: 'core-proof-absent: CELL-1·land/MISSING-SCENE', steps: [{ name: 'core-proof', exit: 1 }] })).toBe('red');
  expect(contractScenesOf({ contractScenes: { status: 'red' } })).toBe('red');
  expect(contractScenesOf({ contractScenes: { status: 'unmeasured' } })).toBe('red');
  // said in the receipt for the judge of the cell: it stops no landing and is no green
  expect(contractScenesOf({ coreProof: { status: 'red', note: 'x' }, contractScenes: { status: 'noted' } })).toBeUndefined();
  expect(contractScenesOf({ coreProof: 'pass' })).toBe('absent');
  expect(contractScenesOf({ contractScenes: '' })).toBe('absent');
  const dir = makeTempDir('contract-scene-');
  const head = 'c'.repeat(40);
  writeFileSync(join(dir, 'receipt.json'), JSON.stringify({
    head, pr: 32, status: 'RED', failure: 'core-proof-absent: CELL-1·land/MISSING-SCENE',
    steps: [{ name: 'core-proof', exit: 1 }, { name: 'focused', exit: 0 }],
  }));
  expect(readPregateReceipt(dir, { red: true, expectedPr: 32 })?.contractScenes).toBe('red');
});


test('one-main receipts require complete identities and two distinct servers; legacy receipts keep their contract', () => {
  const dir = makeTempDir('receipt-one-main-');
  const good = { pr: 1526, head: 'a'.repeat(40), measuredOn: 'b'.repeat(40), servers: ['server-a', 'server-b'], tests: ['src/a.test.ts'], scenes: ['judge/a'] };
  expect(readPregateReceipt(dir, {}, JSON.stringify(good))).toMatchObject(good);
  for (const bad of [
    { pr: undefined }, { pr: '1526' }, { pr: 0 }, { pr: 1.5 },
    { head: 'a'.repeat(12) }, { measuredOn: 'b'.repeat(12) }, { measuredOn: null },
    { servers: undefined }, { servers: [] }, { servers: ['server-a'] },
    { servers: ['server-a', 'server-a'] }, { servers: ['server-a', 'SERVER-A'] },
    { tests: [3] }, { tests: 'src/a.test.ts' }, { scenes: [null] }, { scenes: 'judge/a' },
    { servers: ['server-a', '  '] }, { servers: ['  ', 'server-b'] }, { servers: ['server-a', 2] }, { servers: ['a', 'b', 'c'] },
  ]) expect(readPregateReceipt(dir, {}, JSON.stringify({ ...good, ...bad }))).toBeNull();
  expect(readPregateReceipt(dir, {}, JSON.stringify({ head: 'old-short-head' }))?.head).toBe('old-short-head');
});
