import { expect, spyOn, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DecisionLedger } from '../../decisions/decision-ledger.js';
import { readLedger } from '../../land-graph/land-graph.js';
import { winPolicy, winStore } from '../../land-graph/win-real-machine.js';
import { simCli } from '../../ux-sim/in-process-cli.js';
import { mergeFixture, measureFailures } from '../../ux-sim/sim-world/land/smart-receipt-common.js';
import { appendReceiptRow, putReceiptRow, readReceiptRows } from '../receipt/index.js';
import { loadReceiptLedgerShape, receiptLedgerPath } from '../receipt/ledger-policy.js';
import { carryReceipt, deniesBaseline } from './index.js';

async function fixture(run: (f: ReturnType<typeof mergeFixture>, root: string) => void | Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'carry-'));
  try { await run(mergeFixture(root), root); }
  finally { rmSync(root, { recursive: true, force: true }); }
}

test('context drift, main overlap and own edits are measured independently', () => fixture((f, stateRoot) => {
  const { repo, oldHead, newHead } = f;
  const input = { repo, stateRoot, pr: 42, kind: 'win', oldHead, newHead };
  expect(carryReceipt(input)).toMatchObject({ verdict: 'carry', evidence: {
    sameOwnChange: 'own-lines', mainFiles: ['context.txt'], overlap: [] } });
  expect(carryReceipt({ ...input, newHead: f.overlap })).toMatchObject({
    verdict: 'rerun', evidence: { overlap: ['other.ps1'] } });
  expect(carryReceipt({ ...input, newHead: f.changed })).toMatchObject({
    verdict: 'rerun', evidence: { sameOwnChange: null, overlap: [] } });
  expect(carryReceipt({ ...input, oldHead: newHead, newHead: f.overlap, policy: {
    kinds: { win: { paths: ['elsewhere/**'] } } } })).toMatchObject({ verdict: 'carry', evidence: { sameOwnChange: 'patch-id' } });
  expect(readReceiptRows(receiptLedgerPath(stateRoot))).toHaveLength(4);
}));

test('each refusal has one audit row, including repeated decisions', () => fixture(({ repo, oldHead, newHead }, stateRoot) => {
  const input = { repo, pr: 42, kind: 'win', stateRoot, oldHead, newHead };
  const bad = { kinds: { win: { paths: { from: 'absent.yaml', key: 'paths' } } } };
  for (const change of [{ kind: 'unknown' }, { policy: bad }, { policy: bad }, { repo: join(repo, 'absent') },
    { policy: { kinds: { win: { paths: [] } } } }, { recordedPatchId: 'a'.repeat(40) }]) {
    expect(carryReceipt({ ...input, ...change }).verdict).toBe('rerun');
  }
  const rows = readReceiptRows(receiptLedgerPath(stateRoot));
  expect(rows).toHaveLength(6);
  for (const row of rows) expect(row).toMatchObject({ kind: 'carry', status: 'rerun', head: newHead, ref: oldHead,
    pr: 42, id: expect.stringMatching(/^carry:/), why: expect.stringMatching(/^.+$/) });
}));

const check = 'win-real-machine';
function decision(stateDir: string, head: string, auto = false) {
  const ledger = new DecisionLedger({ stateDir, resolveVersion: () => ({ released: '0.4.16', dev: null, codename: null }) });
  const binding = JSON.stringify({ baseline: true, pr: 1, head, check, logPath: 'logs/main.log' });
  if (!auto) return ledger.recordSeatDecision({ seat: 'OP', title: 'Windows baseline', decision: binding, delegation: 'Train operations' }).id;
  const raised = ledger.raise({ title: 'Windows baseline', category: 'publish', scqa: { s: 'Failed', c: 'Hold' },
    options: [{ key: 'a', label: 'Accept', consequence: binding }, { key: 'b', label: 'Hold', consequence: 'Wait' }],
    recommendation: { option: 'a', why: 'Reported' }, raisedBy: { agent: 'OP', track: 'S' } });
  return ledger.decide(raised.id, 'a', { kind: 'auto', agent: 'OP', delegation: 'Train operations' }).id;
}

for (const source of ['SD', 'auto', 'manual put', 'subset', 'extra failure', 'different base'] as const) {
  test(`baseline carry evidence — ${source}`, () => fixture(async (f, root) => {
    const store = winStore(root, f.patch, undefined, f.repo);
    const base = f.git('merge-base', f.oldHead, 'origin/main');
    if (source === 'manual put') {
      putReceiptRow(receiptLedgerPath(root), { kind: 'pregate', goal: null, pr: 1, odi: 'b'.repeat(40), head: base,
        status: 'RED', writer: 'win-receipt-runner', ref: JSON.stringify({ base, failures: ['A'] }) }, loadReceiptLedgerShape());
    } else if (source !== 'SD' && source !== 'auto') {
      if (source === 'different base') f.git('update-ref', 'refs/remotes/origin/main', base + '^');
      await measureFailures(root, f, 1, source === 'extra failure' ? ['A', 'C'] : ['A']);
      f.git('update-ref', 'refs/remotes/origin/main', 'main');
    }
    const waiver = { pr: 1, head: f.oldHead, result: 'waived', by: 'OP', reason: 'unrelated wording',
      baseline: true, check, decisionId: source === 'SD' || source === 'auto' ? decision(root, f.oldHead, source === 'auto') : undefined } as const;
    store.write(waiver);
    expect(store.decide({ number: 1, head: f.oldHead, files: ['setup.ps1'] })).toBe(source === 'subset' ? 'waived' : 'missing');
    expect(store.decide({ number: 1, head: f.newHead, files: ['setup.ps1'], check })).toBe(source === 'subset' ? 'waived' : 'missing');
    expect(readLedger(root).filter(row => row.event === 'receipt.carried')).toHaveLength(source === 'subset' ? 1 : 0);
  }));
}

for (const [label, fields] of [
  ['empty reason', { baseline: true, reason: '' }],
  ['whitespace reason', { baseline: true, reason: '   ' }],
  ['no decision', { baseline: true, reason: 'baseline failure', decisionId: undefined }],
  ['unknown decision', { baseline: true, reason: 'baseline failure', decisionId: 'unknown' }],
  ['missing reason', { baseline: true }],
  ['unreadable reason', { baseline: true, reason: 42 }],
  ['ordinary waiver', { reason: 'offline' }],
  ['no baseline key despite baseline wording', { reason: 'baseline failure on main' }],
  ['non-boolean baseline', { baseline: 'true', reason: 'baseline' }],
] as const) {
  test(`waived row with ${label} records rerun and no carry`, () => fixture(async (f, root) => {
    const store = winStore(root, f.patch, undefined, f.repo);
    const dir = join(root, winPolicy().receipt_dir);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '1.jsonl'), JSON.stringify({ pr: 1, head: f.oldHead, at: new Date().toISOString(),
      result: 'waived', by: 'OP', check, decisionId: decision(root, f.oldHead), ...fields }) + '\n');
    expect(store.decide({ number: 1, head: f.newHead, check, files: ['setup.ps1'] })).toBe('missing');
    expect(readReceiptRows(receiptLedgerPath(root)).map(row => row.status)).toEqual(['rerun']);
    expect(readLedger(root).filter(row => row.event === 'receipt.carried')).toHaveLength(0);
  }));
}

// Reason text never GRANTS a carry: authority = the baseline key (=== true) ⊕ the runner's own main-baseline row. A reason that DENIES the
// baseline contradicts the key and withholds the carry (#46942 r1 must · fail closed); an empty reason is refused as unreadable.
test('a reason never grants a carry · a reason that denies the baseline withholds it', () => fixture(async (f, root) => {
  const store = winStore(root, f.patch, undefined, f.repo);
  const decide = (pr: number) => store.decide({ number: pr, head: f.newHead, check, files: ['setup.ps1'] });
  const waive = (pr: number, reason: string, baseline?: true) =>
    store.write({ pr, head: f.oldHead, result: 'waived', by: 'OP', reason, check, ...(baseline ? { baseline } : {}) });
  const affirm = ['baseline failure on main', '기준선 실패 재현'];
  const deny = ['not a baseline issue', 'not baseline', 'non-baseline flake', '기준선 아님', '베이스라인 문제 아닌 것', '비기준선 실패'];
  let pr = 0;
  for (const reason of [...affirm, ...deny]) {
    waive(++pr, reason); // no key → refused, whatever the wording
    expect(decide(pr)).toBe('missing');
    ++pr;
    if (deny.includes(reason)) expect(() => waive(pr, reason, true)).toThrow('--reason');
    else waive(pr, reason, true);
    expect(decide(pr)).toBe('missing');
    await measureFailures(root, f, ++pr, ['A']);
    if (deny.includes(reason)) expect(() => waive(pr, reason, true)).toThrow('--reason');
    else waive(pr, reason, true);
    expect(decide(pr)).toBe(affirm.includes(reason) ? 'waived' : 'receipt-fail');
    if (deny.includes(reason)) {
      expect(carryReceipt({ repo: f.repo, stateRoot: root, pr, kind: 'win', oldHead: f.oldHead, newHead: f.newHead,
        waiverReason: reason, baseline: true })).toMatchObject({ verdict: 'rerun', why: expect.stringContaining('denies baseline') });
    }
  }
  // Two affirmative waivers and six underlying failure receipts carry; no denied waiver does.
  expect(readLedger(root).filter(row => row.event === 'receipt.carried')).toHaveLength(8);
  await measureFailures(root, f, ++pr, ['A']);
  expect(() => waive(pr, '', true)).toThrow('--by / --reason'); // empty reason = unreadable (presence check), refused at write
  expect(decide(pr)).toBe('receipt-fail'); // the runner's failure row stands; nothing waived
}));

test('deniesBaseline reads negations only', () => {
  for (const r of ['not a baseline issue', 'NOT the baseline', 'non-baseline', 'isn\'t baseline', '기준선 아님', '기준선이 아니다', '비 기준선']) expect(deniesBaseline(r)).toBe(true);
  for (const r of ['baseline failure on main', '기준선 실패 재현', 'main baseline also red']) expect(deniesBaseline(r)).toBe(false);
});

// #46942 r1e must: English post-negation («baseline is not the issue») was read as affirmative → the carry went through.
test('deniesBaseline reads English post-negation · the waiver carry is refused', () => fixture(async (f, root) => {
  const post = ['baseline is not the issue', 'Baseline isn\'t the cause', 'the baseline wasn\'t reproduced', 'baseline failure was not seen on main',
    'baseline doesn\'t apply here', 'baseline’s not it', 'isn\'t a baseline issue', 'not really a baseline problem',
    'baseline is definitely not the issue', 'baseline failure was not caused by this PR' /* intended over-refusal → re-run */,
    '기준선, 아님', 'baseline. not' /* r1h: punctuation-split negation */];
  for (const r of [...post, 'baseline: no']) expect([r, deniesBaseline(r)]).toEqual([r, true]);
  for (const r of ['baseline is red on main too', 'baseline failure on main (reproduced twice)', '기준선 실패 · main 에서도 재현']) expect([r, deniesBaseline(r)]).toEqual([r, false]);
  // r1h (목자20): whole reason, no clause split — punctuation between the mention and the negation can't hide it. Affirmations that carry a
  // negation anywhere are refused ON PURPOSE (intended over-refusal = a re-run).
  for (const r of ['기준선, 아님', 'baseline. not', 'baseline; no', '베이스라인! 아닙니다', 'not flaky: baseline on main',
    'baseline failure on main, not caused by this PR', 'baseline red on main; not flaky']) expect([r, deniesBaseline(r)]).toEqual([r, true]);
  // r1f (목자20 방향): any negation in a baseline clause denies — an adverb between can't slip through, and an affirming sentence with a
  // negation in the same clause is refused ON PURPOSE (intended over-refusal = a re-run · the reason never grants a carry).
  for (const r of ['baseline is definitely not the issue', 'baseline is clearly and obviously never the cause', 'baseline failure was not caused by this PR',
    '기준선 문제는 전혀 아닙니다', '이건 기준선과 관계 없음']) expect([r, deniesBaseline(r)]).toEqual([r, true]);
  const store = winStore(root, f.patch, undefined, f.repo);
  let pr = 100;
  for (const reason of post) { // store reasons forbid «:» (safeReason) — «baseline: no» is the pure-reader row above
    await measureFailures(root, f, ++pr, ['A']);
    expect(() => store.write({ pr, head: f.oldHead, result: 'waived', by: 'OP', reason, check, baseline: true })).toThrow('--reason');
    expect([reason, store.decide({ number: pr, head: f.newHead, check, files: ['setup.ps1'] })]).toEqual([reason, 'receipt-fail']);
    expect(carryReceipt({ repo: f.repo, stateRoot: root, pr, kind: 'win', oldHead: f.oldHead, newHead: f.newHead, waiverReason: reason, baseline: true }))
      .toMatchObject({ verdict: 'rerun', why: expect.stringContaining('denies baseline') });
  }
  // Each refused waiver leaves its measured failure available to carry.
  expect(readLedger(root).filter(row => row.event === 'receipt.carried')).toHaveLength(12);
}));

test('winStore carries failures and only baseline OP waivers, retaining the original reason', () => fixture(async (f, root) => {
  const store = winStore(root, f.patch, undefined, f.repo);
  await measureFailures(root, f, 1, ['A']);
  const reason = '기준선 실패 재현';
  store.write({ pr: 1, head: f.oldHead, result: 'waived', by: 'OP', reason, baseline: true });
  expect(store.show(1).at(-1)).toMatchObject({ baseline: true, reason });
  store.write({ pr: 2, head: f.oldHead, result: 'waived', by: 'OP', reason: 'offline' });
  store.write({ pr: 3, head: f.oldHead, result: 'fail', host: 'sim', summary: '0 pass · 1 fail' });
  const decide = (number: number) => store.decide({ number, head: f.newHead, check, files: ['setup.ps1'] });
  expect(decide(1)).toBe('waived');
  expect(decide(2)).toBe('missing');
  expect(decide(3)).toBe('receipt-fail');
  const rows = readReceiptRows(receiptLedgerPath(root));
  expect(rows).toHaveLength(3);
  expect(rows[0]?.why).toContain(reason);
}));

test('an unreadable newer failure cannot be bypassed with an older pass', () => fixture((f, root) => {
  const store = winStore(root, f.patch, undefined, f.repo);
  store.write({ pr: 1, head: f.oldHead, result: 'pass', host: 'sim', summary: '1 pass · 0 fail' });
  const unavailable = 'f'.repeat(40);
  winStore(root, () => 'a'.repeat(40)).write({ pr: 1, head: unavailable, result: 'fail', host: 'sim', summary: '0 pass · 1 fail' });
  expect(store.decide({ number: 1, head: f.newHead, files: ['setup.ps1'] })).toBe('missing');
}));

test('a review-only one-line exception is not a clean main merge', () => fixture((f, stateRoot) => {
  const oldHead = f.commit('review.md', 'first\n');
  const newHead = f.commit('review.md', 'first\nsecond\n');
  expect(carryReceipt({ stateRoot, repo: f.repo, pr: 42, kind: 'win', oldHead, newHead }).verdict).toBe('rerun');
}));

test('receipt put --kind carry is reserved even with a valid ref', async () => {
  const root = mkdtempSync(join(tmpdir(), 'carry-cli-'));
  try {
    const ledger = receiptLedgerPath(root);
    const out = await simCli(['--config-dir', root, 'receipt', 'put',
      '--kind', 'carry', '--pr', '42', '--goal', 'none', '--odi', 'a'.repeat(40), '--head', 'b'.repeat(40),
      '--ref', 'c'.repeat(40), '--status', 'carry', '--ledger', ledger], {
        mode: 'spawn', stateRoot: root, configRoot: root, allowPaths: [['receipt', 'put']], env: { HOME: root },
      });
    expect(out.exitCode).not.toBe(0);
    expect(out.stderr).toContain('receipt-carry');
    expect(readReceiptRows(ledger)).toHaveLength(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);

test('only the module can write a carry, even when replaying a complete audit row', () => fixture((f, stateRoot) => {
  const ledger = receiptLedgerPath(stateRoot);
  expect(carryReceipt({ ...f, stateRoot, pr: 42, kind: 'win' }).verdict).toBe('carry');
  const rows = readReceiptRows(ledger);
  expect(rows).toHaveLength(1);
  const replay = { ...rows[0], kind: 'carry', goal: null, pr: 42, head: f.newHead, odi: 'a'.repeat(40) };
  expect(() => putReceiptRow(ledger, replay, loadReceiptLedgerShape())).toThrow('receipt-carry');
  expect(() => appendReceiptRow(ledger, replay)).toThrow('receipt-carry');
  expect(() => appendReceiptRow(ledger, { toJSON: () => replay })).toThrow('receipt-carry');
  expect(readReceiptRows(ledger)).toHaveLength(1);
}));

test('a handwritten carry cannot override a Windows overlap', () => fixture((f, root) => {
  const store = winStore(root, f.patch, undefined, f.repo);
  store.write({ pr: 42, head: f.oldHead, result: 'pass', host: 'sim', summary: '1 pass · 0 fail' });
  const ledger = receiptLedgerPath(root);
  mkdirSync(dirname(ledger), { recursive: true });
  writeFileSync(ledger, JSON.stringify({ kind: 'carry', goal: null, pr: 42, head: f.overlap, ref: f.oldHead,
    status: 'carry', why: 'win · patch-id', odi: 'a'.repeat(40), id: 'carry:aaaaaaaa:1', at: new Date().toISOString() }) + '\n');
  const warn = spyOn(console, 'warn').mockImplementation(() => {});
  try {
    expect(store.decide({ number: 42, head: f.overlap, files: ['setup.ps1'] })).toBe('missing');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('receipt-carry'));
    expect(readReceiptRows(ledger).map(row => row.status)).toEqual(['rerun']);
  } finally { warn.mockRestore(); }
}));

test('cheap main carry preserves non-TS own paths and shares the audit ledger', () => fixture((f, stateRoot) => {
  const from = f.git('merge-base', f.oldHead, 'main');
  const to = f.git('merge-base', f.newHead, 'main');
  const input = { repo: f.repo, stateRoot, pr: 42, kind: 'cheap-check', oldHead: f.oldHead, newHead: f.oldHead,
    mainRange: { from, to } };
  expect(carryReceipt(input)).toMatchObject({ verdict: 'rerun', evidence: { overlap: ['context.txt'] } });
  expect(carryReceipt({ ...input, newHead: f.newHead }).verdict).toBe('rerun');
  expect(carryReceipt({ ...input, mainRange: { from: to, to: from } }).verdict).toBe('rerun');
  expect(readReceiptRows(receiptLedgerPath(stateRoot))).toHaveLength(3);
}));
