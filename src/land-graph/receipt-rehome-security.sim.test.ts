import { afterAll, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileDeskStore, parseJobKinds, submit } from '../kit/gate-desk/index.js';
import { runPregateLightJob } from '../kit/gate-desk/live.js';
import { findSameHeadPregateReceipt } from '../kit/receipt/index.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createReceiptSourceFetcher, landReceiptReviewDir, readLandGreenReceipt, readTerraReview } from '../cli/land-graph-cli.js';
import { rehomeOne } from './receipt-rehome.js';
import { FACTS_TTL_MS } from '../kit/resource-facts/index.js';
import { decide } from './land-graph.js';
import type { IdentityMatch } from '../kit/receipt-identity/index.js';
import { createLiveReviewHold, LAND_REVIEW_HOLD_POLICY_FILE, verifyReceiptSecurity } from './review-hold.js';
import { writePregateReceipt } from '../kit/receipt/index.js';
import { runLandTrain, type TrainPorts } from './train/body.js';
import { loadLandTrainPolicyFile } from './train/live.js';
import { parseLandTrainPolicy } from './train/plan.js';

// SEC4-REVIEW-PATH-ONLY (대표 12-07): the shipped policy no longer asks a review for a heuristic REVIEW_REQUIRED receipt — these scenes
// are about receipt-security recovery, so they pin the receipt trigger back on through the policy override the loader reads.
// CROWN-ABSENCE-DELEGATION-1215: they read the admission on the wall clock with the 11-03 absence row expired (every PR needs a clearing
// review) — the pinned file pins that row too, so a live absence window on file (대표 12-15 renewal) never flips them.
const priorReviewHoldPolicy = process.env.ELANOUS_LAND_REVIEW_HOLD_POLICY;
const pinnedPolicyDir = mkdtempSync(join(tmpdir(), 'rehome-hold-policy-'));
{
  const pinned = join(pinnedPolicyDir, 'land-review-hold.yaml');
  const absenceRow = /^  absence_delegation:\n    id: .*\n    granted_at: .*\n    expires_at: .*$/m;
  const text = readFileSync(LAND_REVIEW_HOLD_POLICY_FILE, 'utf8');
  if (!absenceRow.test(text)) throw new Error('land-review-hold.yaml: absence_delegation row not found (pin it here)');
  writeFileSync(pinned, text.replace(/^  pregate_status: \[\]$/m, '  pregate_status: [REVIEW_REQUIRED]')
    .replace(absenceRow, "  absence_delegation:\n    id: crown-1103-0200-absence\n    granted_at: '2026-11-03T02:00:00+09:00'\n    expires_at: '2026-12-12T06:20:00+09:00'"));
  process.env.ELANOUS_LAND_REVIEW_HOLD_POLICY = pinned;
}
afterAll(() => {
  if (priorReviewHoldPolicy === undefined) delete process.env.ELANOUS_LAND_REVIEW_HOLD_POLICY;
  else process.env.ELANOUS_LAND_REVIEW_HOLD_POLICY = priorReviewHoldPolicy;
  rmSync(pinnedPolicyDir, { recursive: true, force: true });
});

test('re-homed receipts preserve security, recover from source, or produce a repair row', async () => {
  const root = mkdtempSync(join(tmpdir(), 'receipt-rehome-security-'));
  try {
    const head = 'a'.repeat(40);
    const status = 'LIGHT_PASS_NOT_FULL_GATE';
    const host = 'test-worker';
    const security = { status: 'REVIEW_REQUIRED', candidates: [{ category: 'fixture' }] };
    const rows: Record<string, unknown>[] = [];
    const fetched: string[] = [];
    const sources = new Map<string, string>();
    const cars = [101, 102, 103].map(pr => {
      const receipt = join(root, String(pr));
      const source = join(root, 'source', String(pr), 'receipt.json');
      const fields = { pr, head, host, status };
      const bytes = JSON.stringify({ ...fields, security }, null, 2) + '\n';
      mkdirSync(receipt);
      writeFileSync(join(receipt, 'receipt.json'), pr === 101 ? bytes : JSON.stringify(fields));
      writeFileSync(join(receipt, 'SUMMARY.json'), JSON.stringify({
        ...fields, receipt: source, receiptSha256: createHash('sha256').update(bytes).digest('hex'),
      }));
      if (pr !== 103) sources.set(source, bytes);
      return { pr, head, receipt, files: ['src/kit/receipt/index.ts'], changedLines: 1, priorRefusals: 0 };
    });
    const admission = createLiveReviewHold({
      stateRoot: root, configRoot: root, accept: () => true,
      carries: () => ({ same: false, unmeasured: false, reason: 'different head' }),
      fetchReceiptSource: (sourceHost, path) => {
        expect(sourceHost).toBe(host);
        fetched.push(path);
        return sources.get(path) ?? null;
      },
      onReceiptSecurity: (pr, head, result) => rows.push({ pr, head, ...result }),
    });
    const ports: TrainPorts = {
      now: Date.now, ledger: row => rows.push(row),
      main: async () => { throw new Error('the simulated reviews have no clearing result'); },
      build: async () => { throw new Error('unreviewed cars must not build'); },
      check: async () => { throw new Error('unreviewed cars must not run checks'); },
      land: async () => { throw new Error('unreviewed cars must not land'); },
      verifyReceipt: async car => {
        const result = admission.admission({ number: car.pr, head: car.head, title: 'Fixture', files: car.files ?? [] }, car.receipt, null);
        return !result.admit && result.cls === 'receipt-security-repair'
          ? { why: result.why }
          : { reviewRequired: !result.admit };
      },
      securityRequired: car => car.reviewRequired === true,
      review: async () => ({ verdict: 'none', securityFindings: [], findings: [] }),
    };
    const out = await runLandTrain(cars, ports, parseLandTrainPolicy(loadLandTrainPolicyFile()), { root });
    expect(out.path).toContain('verify-receipts');
    expect(fetched).toEqual([102, 103].map(pr => join(root, 'source', String(pr), 'receipt.json')));
    expect(rows.filter(row => row.kind === 'refetched')).toEqual([
      { pr: 102, head, kind: 'refetched', security: { status: 'REVIEW_REQUIRED', candidates: 1 } },
    ]);
    expect(rows.find(row => row.kind === 'repair')).toMatchObject({ pr: 103, head, why: 'Original receipt unavailable or its checksum changed' });
    expect(rows.filter(row => row.event === 'train.review').map(row => row.pr)).toEqual([101, 102]);
    expect(out.sentBack.find(row => row.pr === 103)?.why).toContain('Restore the original receipt');
    expect(out.landed).toEqual([]);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test('admission uses the verified original when a readable local block was changed', () => {
  withReceipt((fixture) => {
    const { dir, fields, source, admission } = fixture;
    writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ ...fields, security: { status: 'CLEAN', candidates: [] } }));
    expect(admission(source).admission(fixture.pr, dir, null)).toMatchObject({ admit: false, cls: 'review-required' });
    expect(admission(null).admission(fixture.pr, dir, null)).toMatchObject({ admit: false, cls: 'receipt-security-repair' });
    expect(admission(source).admission({ ...fixture.pr, number: fields.pr + 1 }, dir, null))
      .toMatchObject({ admit: false, cls: 'receipt-security-repair' });
  });
});

test.each([null, '{', '[]', '{}'])('selection and admission recover a missing or malformed receipt (%s)', (local) => {
  withReceipt(({ dir, source, fields, pr, admission }) => {
    if (local !== null) writeFileSync(join(dir, 'receipt.json'), local);
    const receipt = readLandGreenReceipt(dir, fields.pr, fields.head, () => source);
    expect(receipt).toMatchObject({ dir, head: fields.head, pr: fields.pr });
    expect(admission(source).admission(pr, receipt!.dir, null)).toMatchObject({ admit: false, cls: 'review-required' });
    expect(readLandGreenReceipt(dir, fields.pr, fields.head, () => source + ' ')).toBeNull();
    const missing = readLandGreenReceipt(dir, fields.pr, fields.head, () => null);
    expect(missing).toBeNull();
    const repairDir = landReceiptReviewDir(pr.number, pr.head, missing, [dir]);
    const reviewHold = admission(null).admission(pr, repairDir, null);
    expect(reviewHold).toMatchObject({ admit: false, cls: 'receipt-security-repair' });
    expect(decide({
      pr: { ...pr, author: 'OP', base: 'main', draft: false, state: 'OPEN' },
      reviewHold, receipt: missing, olderReceiptHead: null, focused: null, hold: null, security: [],
      landedBefore: false, cardSeat: 'OP',
    })).toMatchObject({ action: 'wait', cls: 'receipt-security-repair' });
  });
});

test('admission requires the verified receipt head to match or carry to the current head', () => {
  withReceipt(({ dir, source, pr, admission }) => {
    writeFileSync(join(dir, 'receipt.json'), source);
    const moved = { ...pr, head: 'b'.repeat(40) };
    expect(admission(null).admission(moved, dir, null)).toMatchObject({ admit: false, cls: 'receipt-security-repair' });
    const carried = admission(null, { same: true, via: 'patch-id', patchId: 'c'.repeat(40) });
    expect(carried.admission(moved, dir, null)).toMatchObject({ admit: false, cls: 'review-required' });
  });
});

test('source fetch retries a worker after the host-facts cooldown', () => {
  let now = 0;
  let calls = 0;
  const fetch = createReceiptSourceFetcher(() => {
    calls += 1;
    return calls === 1 ? { status: 255, stdout: '' } : { status: 0, stdout: 'recovered' };
  }, () => null, () => now);
  expect(fetch('test-worker', '/test/receipt.json')).toBeNull();
  expect(fetch('test-worker', '/test/receipt.json')).toBeNull();
  expect(calls).toBe(1);
  now += FACTS_TTL_MS;
  expect(fetch('test-worker', '/test/receipt.json')).toBe('recovered');
  expect(calls).toBe(2);
});

function withReceipt(run: (fixture: {
  dir: string;
  source: string;
  fields: { pr: number; head: string; host: string; status: string };
  pr: { number: number; head: string; title: string; files: string[] };
  admission: (source: string | null, identity?: IdentityMatch) => ReturnType<typeof createLiveReviewHold>;
}) => void): void {
  const root = mkdtempSync(join(tmpdir(), 'receipt-verification-'));
  try {
    const fields = { pr: 104, head: 'a'.repeat(40), host: 'test-worker', status: 'LIGHT_PASS_NOT_FULL_GATE' };
    const { pr: number, ...summary } = fields;
    const dir = join(root, `${number}-${fields.head.slice(0, 12)}-${fields.host}`);
    mkdirSync(dir);
    const source = JSON.stringify({ ...fields, security: { status: 'REVIEW_REQUIRED', candidates: [{ category: 'fixture' }] } }) + '\n';
    writeFileSync(join(dir, 'SUMMARY.json'), JSON.stringify({
      ...summary, receipt: join(root, 'source', 'receipt.json'), receiptSha256: createHash('sha256').update(source).digest('hex'),
    }));
    run({
      dir, source, fields, pr: { number, head: fields.head, title: 'Fixture', files: ['README.md'] },
      admission: (bytes, identity) => createLiveReviewHold({
        stateRoot: root, configRoot: root, accept: () => true,
        carries: () => identity ?? { same: false, unmeasured: false, reason: 'different head' },
        fetchReceiptSource: () => bytes,
      }),
    });
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
}

test('a light receipt written by the shared receipt writer (gate desk · re-home) is admitted without a repair row', () => {
  const root = mkdtempSync(join(tmpdir(), 'receipt-writer-digest-'));
  try {
    const pr = 104;
    const head = 'b'.repeat(40);
    const dir = join(root, `${pr}-${head.slice(0, 12)}-desk-host`);
    // The payload and summary the gate desk light runner writes (src/kit/gate-desk/live.ts runPregateLightJob).
    writePregateReceipt(dir, {
      pr, head, host: 'desk-host', mode: 'light', mergedOk: true, status: 'LIGHT_PASS_NOT_FULL_GATE', grade: 'L2',
      focused: [], steps: [{ name: 'focused', exit: 0 }], security: { status: 'REVIEW_REQUIRED', candidates: [], scanned: false },
    }, { pr, head, host: 'desk-host', mode: 'light', status: 'LIGHT_PASS_NOT_FULL_GATE', grade: 'L2', stages: ['focused:0'] });
    expect(verifyReceiptSecurity(dir, pr)).toMatchObject({ kind: 'local', head });
    const rows: unknown[] = [];
    const admission = createLiveReviewHold({
      stateRoot: root, configRoot: root, accept: () => true,
      carries: () => ({ same: false, unmeasured: false, reason: 'different head' }),
      onReceiptSecurity: (p, h, result) => rows.push({ p, h, ...result }),
    }).admission({ number: pr, head, title: 'Fixture', files: ['src/kit/receipt/index.ts'] }, dir, null);
    expect(!admission.admit && admission.cls === 'receipt-security-repair').toBe(false);
    expect(rows).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('original REVIEW_REQUIRED survives re-receipt and clean terra WARN boards through decision and train', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rehome-review-warn-'));
  try {
    const pr = 451;
    const head = 'b'.repeat(40);
    const host = 'test-worker';
    const status = 'LIGHT_PASS_NOT_FULL_GATE';
    const fields = { pr, head, host, status };
    const security = { status: 'REVIEW_REQUIRED', candidates: [{ category: 'fixture' }] };
    const bytes = JSON.stringify({ ...fields, security });
    const source = join(root, 'worker', 'receipt.json');
    const original = join(root, 'original');
    const stateRoot = join(root, 'state');
    const seatState = join(root, 'seat-state');
    mkdirSync(original);
    writeFileSync(join(original, 'receipt.json'), bytes);
    writeFileSync(join(original, 'SUMMARY.json'), JSON.stringify({
      ...fields, receipt: source, receiptSha256: createHash('sha256').update(bytes).digest('hex'),
    }));
    // Exercise the actual re-gate writer rather than pretending admission rewrites the local file.
    const kinds = parseJobKinds(readFileSync(join(import.meta.dir, '../../graphs/policies/job-kinds.yaml'), 'utf8'));
    const store = fileDeskStore(join(stateRoot, 'gate-desk'), () => 1_700_000_000_000);
    const job = submit(store, kinds, { kind: 'pregate-light', by: 'land-graph-rehome', params: { pr: String(pr), head } }, 1_700_000_000_000).job;
    const result = runPregateLightJob({ ...job, host }, {
      stateRoot, seatState, timeoutMs: 60_000, now: () => 1_700_000_000_000,
      ensureCommit: () => ({ ok: true }),
      runRemote: () => ({ kind: 'done', rc: 0, stderr: '', stdout: [
        '__GATE_DESK_PREGATE_BEGIN__', JSON.stringify({ head, grade: 'L2', focused: ['fixture'],
          steps: [{ name: 'focused', exit: 0 }], focusedRaw: '1 pass\n0 fail\n', failure: null }), '__GATE_DESK_PREGATE_END__',
      ].join('\n') }),
    });
    expect(result).toMatchObject({ rc: 0 });
    const receipt = findSameHeadPregateReceipt(seatState, pr, head);
    expect(receipt).not.toBeNull();
    const reissued = receipt!.dir;
    const reissuedSummary = JSON.parse(readFileSync(join(reissued, 'SUMMARY.json'), 'utf8'));
    const reissuedBytes = readFileSync(join(reissued, 'receipt.json'), 'utf8');
    const admission = createLiveReviewHold({
      stateRoot: root, configRoot: root, accept: () => true,
      carries: () => ({ same: false, unmeasured: false, reason: 'different head' }),
      fetchReceiptSource: (sourceHost, path) => sourceHost !== host ? null
        : path === source ? bytes : path === reissuedSummary.receipt ? reissuedBytes : null,
    });
    const carPr = { number: pr, head, title: 'Fixture', files: ['src/kit/receipt/index.ts'] };
    const originalAdmission = admission.admission(carPr, original, null);
    expect(originalAdmission).toMatchObject({ admit: false, cls: 'review-required' });

    const requests: unknown[] = [];
    const rehome = rehomeOne({
      perTickMax: 1, stranded: () => ({ stranded: false, why: 'available' }), open: () => null,
      submit: (number, sha, why) => { requests.push({ number, sha, why }); return { key: 'job', reused: false, terminal: false, status: 'queued' }; },
      collect: () => [],
    }, pr, head, 0, 'receipt-security-repair');
    expect(rehome.action).toBe('requested');
    expect(requests).toEqual([{ number: pr, sha: head, why: 'receipt-security-repair' }]);
    expect(admission.admission(carPr, reissued, null)).toMatchObject({ admit: false, cls: 'review-required' });
    expect(JSON.parse(readFileSync(join(reissued, 'receipt.json'), 'utf8')).security).toEqual({
      status: 'REVIEW_REQUIRED', candidates: [], scanned: false,
    });

    const reviewDir = join(root, 'review-results');
    mkdirSync(reviewDir, { recursive: true });
    writeFileSync(join(reviewDir, `pr-${pr}-${head.slice(0, 12)}.json`), JSON.stringify({
      model: 'acp:claude/opus', verdict: 'WARN', reviewed: true,
      headCommit: head, findings: [], securityFindings: [],
    }));
    expect(readTerraReview(reviewDir, pr, head)).toEqual({ verdict: 'WARN', securityFindings: [] });
    expect(admission.admission(carPr, reissued, null)).toMatchObject({ admit: true, via: 'clear' });
    const decision = decide({
      pr: { ...carPr, state: 'OPEN', base: 'main', headRef: 'fixture', draft: false, author: 'HAND-04' },
      receipt: receipt!, olderReceiptHead: null, focused: { pass: 1, fail: 0 }, hold: null,
      security: [], landedBefore: false, terra: readTerraReview(reviewDir, pr, head),
      reviewHold: admission.admission(carPr, reissued, null),
    });
    expect(decision.action).toBe('land');

    let reviewCalls = 0;
    let landed = false;
    const ports: TrainPorts = {
      now: Date.now, ledger: () => {}, main: async () => 'base',
      verifyReceipt: async car => {
        const result = admission.admission(carPr, car.receipt, null);
        return !result.admit && result.cls === 'receipt-security-repair' ? { why: result.why } : { reviewRequired: true };
      },
      securityRequired: car => car.reviewRequired === true,
      review: async () => {
        reviewCalls++;
        const terra = readTerraReview(reviewDir, pr, head);
        const result = admission.admission(carPr, reissued, null);
        return { verdict: terra && result.admit ? 'PASS' : 'none', securityFindings: terra?.securityFindings ?? [], findings: [] };
      },
      build: async (_base, cars) => ({ commit: 'integrated', merged: [...cars], conflicts: [] }),
      check: async () => ({ verdict: 'green', detail: 'simulated check' }),
      land: async () => { landed = true; return { landed: true, detail: 'simulated land' }; },
    };
    await runLandTrain([{ pr, head, receipt: reissued, files: carPr.files, changedLines: 1, priorRefusals: 0, reviewRequired: true }],
      ports, parseLandTrainPolicy(loadLandTrainPolicyFile()), { root });
    expect(reviewCalls).toBeGreaterThan(0);
    expect(landed).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
