import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { goalFactReader, liveGoalFactPorts } from './goal-facts.js';
import { triesText } from './tries.js';

test('known PR waits close at placement with their reason, but unknown and other kinds remain open', () => {
  const lines = ['busy-files', 'held', 'waits-its-turn', 'cheap-check row for abcdef123456 is queued', 'merge-conflict', 'red', 'unknown', ''];
  const reader = goalFactReader({ failureFacts: () => new Map(lines.map((line, i) => [String(i), { kind: 'pr', status: 'routed', ref: '123', line }])) });
  expect(lines.map((_, i) => !!reader.closed(`FU-RECOVERY-${i}`))).toEqual([true, true, true, true, false, false, false, false]);
  expect(reader.closed('FU-RECOVERY-0')).toBe('Not a repair: PR 123 waiting reason busy-files');
  expect(goalFactReader({ failureFacts: () => new Map([['x', { kind: 'test', status: 'new', line: 'held' }]]) }).closed('FU-RECOVERY-x')).toBeNull();
});

test('recovery retry replaces the embedded failure snapshot with current inbox evidence', () => {
  const reader = goalFactReader({ failureFacts: () => new Map([
    ['INC-1', { status: 'fixing', line: 'Body capsule: refused', ref: 'batch:sim', evidence: 'slots exhausted' }],
  ]) });
  const goal = 'Task: RECOVERY inbox. Failure data only: \\u007b"id":"INC-1","evidence":"pending"}\nCell title: RECOVERY\n';
  const text = reader.text({ id: 'FU-RECOVERY-INC-1', version: '0.4.24' }, goal);
  expect(text).toContain('slots exhausted');
  expect(text).not.toContain('pending');
  expect(text).toContain('Cell title: RECOVERY');
});

test('a conflict with main is the cause of its own PR; the same words of another failure stay one cause', () => {
  const row = (id: string, line: string, ref: string) => [id, { status: 'routed', line, ref, goalId: id }] as const;
  const r = goalFactReader({ failureFacts: () => new Map([row('A', 'merge-tree conflict with main ⊕ main', '101'), row('B', 'merge-tree conflict with main ⊕ main', '#102'), row('C', 'merge-conflict', '101'),
    row('D', 'held', '103'), row('E', 'held', '104'), row('F', 'merge conflict with main: src/a.ts', 'seat')]) as never });
  expect(['A', 'B', 'C', 'D', 'E', 'F'].map(r.clash)).toEqual([101, 102, 101, null, null, null]);
  expect(r.cause('A')).not.toBe(r.cause('B')); expect(r.cause('A')).toBe(r.cause('C')); expect(r.cause('D')).toBe(r.cause('E'));
});

const A = 'a1'.repeat(20), B = 'b2'.repeat(20), C = 'c3'.repeat(20), D = 'd4'.repeat(20);
/** Red receipts of #7 as the gate leaves them, one minute apart, and the reader HQ uses. */
function redsOf(reds: readonly { head: string; test?: string }[], present?: string) {
  const root = mkdtempSync(join(tmpdir(), 'newest-red-')), seat = join(root, 'seat'), state = join(root, 'state');
  mkdirSync(join(seat, 'RES/evidence/PREGATE-RED'), { recursive: true });
  reds.forEach(({ head, test: name }, i) => {
    const dir = join(seat, 'RES/evidence/PREGATE-RED', `7-${head.slice(0, 12)}-server-${i}`); mkdirSync(dir);
    writeFileSync(join(dir, 'receipt.json'), JSON.stringify(name ? { pr: 7, head, status: 'RED', failure: 'FOCUSED_NEW_FAILURE', steps: [{ name: 'focused', exit: 1 }] } : { pr: 7, head, status: 'RED', failure: 'TimeoutExpired' }));
    if (name) writeFileSync(join(dir, 'focused.raw'), `(fail) ${name} [1.00ms]\n`);
    utimesSync(dir, 1_800_000_000 + i * 60, 1_800_000_000 + i * 60);
  });
  if (present) { mkdirSync(join(state, 'loop-agents/fleet-conductor'), { recursive: true }); writeFileSync(join(state, 'loop-agents/fleet-conductor/open-heads.json'), JSON.stringify({ 7: { head: present, at: 1 } })); }
  const reader = goalFactReader({ redReceipt: liveGoalFactPorts(state, seat).redReceipt });
  const text = (goal: string) => reader.text({ id: 'LAND-REPAIR-7', version: 'elan' }, goal);
  return { text, end: () => rmSync(root, { recursive: true, force: true }) };
}

const RED = `PR #7 @ ${A.slice(0, 12)} is red. The receipt: /x/receipt.json`;

test('a repair written for an old head hears the red of the present head, and that it is another one', () => {
  const r = redsOf([{ head: A, test: 'first failure' }, { head: B, test: 'second failure' }], B);
  try {
    const text = r.text(RED);
    expect(text).toContain('- second failure'); expect(text).not.toContain('- first failure');
    expect(text).toContain(`the failure at ${B.slice(0, 12)} below is the one of its present head`);
  } finally { r.end(); }
});

test('the present head has no result yet: the text says so and hands over no older red', () => {
  const r = redsOf([{ head: A, test: 'first failure' }, { head: B, test: 'second failure' }], C);
  try {
    const text = r.text(RED);
    expect(text).toContain(`its present head ${C.slice(0, 12)} has no red result at HQ yet`);
    expect(text).not.toMatch(/- (first|second) failure/u); expect(text).not.toContain('is not at HQ and not on this server');
  } finally { r.end(); }
});

test('the same head as the goal names: its receipt, and no word about a move', () => {
  const r = redsOf([{ head: A, test: 'first failure' }], A);
  try { const text = r.text(RED); expect(text).toContain('- first failure'); expect(text).not.toContain('moved after'); } finally { r.end(); }
});

test('a receipt of an older head that arrives later stays old', () => {
  const r = redsOf([{ head: A, test: 'first failure' }, { head: C, test: 'present failure' }, { head: B, test: 'late receipt' }], C);
  try { for (const goal of [RED, 'no head named']) { const text = r.text(goal); expect(text).toContain('- present failure'); expect(text).not.toContain('late receipt'); } } finally { r.end(); }
});

test('the present head is not known: the newest red, and the text says that it may be old', () => {
  const r = redsOf([{ head: A, test: 'first failure' }, { head: B, test: 'second failure' }]);
  try { const text = r.text(RED); expect(text).toContain('- second failure'); expect(text).toContain('whether that is still the present head is not known'); expect(r.text('no head named')).not.toContain('second failure'); } finally { r.end(); }
});

test('a goal about a head that never went red hears no old red; a server fault does not hide the real failure of the same head', () => {
  const r = redsOf([{ head: A, test: 'real failure' }, { head: A }], A), other = redsOf([{ head: A, test: 'old failure' }], D);
  try {
    expect(r.text(RED)).toContain('- real failure');
    const text = other.text(`PR #7 @ ${D.slice(0, 12)}: review-must-fix`); expect(text).not.toContain('old failure'); expect(text).not.toContain('no red result');
  } finally { r.end(); other.end(); }
});

test('an incomplete red receipt is read again when its named failure arrives', () => {
  const root = mkdtempSync(join(tmpdir(), 'red-retry-')), seat = join(root, 'seat'), state = join(root, 'state');
  try {
    const dir = join(seat, 'RES/evidence/PREGATE-RED', `7-${A.slice(0, 12)}-server`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ pr: 7, head: A, status: 'RED', failure: 'FOCUSED_NEW_FAILURE', steps: [{ name: 'focused', exit: 1 }] }));
    writeFileSync(join(dir, 'focused.raw'), '');
    mkdirSync(join(state, 'loop-agents/fleet-conductor'), { recursive: true });
    writeFileSync(join(state, 'loop-agents/fleet-conductor/open-heads.json'), JSON.stringify({ 7: { head: A, at: 1 } }));
    const ports = liveGoalFactPorts(state, seat);
    expect(ports.redHeads([7]).get(7)?.reds[0]?.names).toEqual([]);
    writeFileSync(join(dir, 'focused.raw'), '(fail) shared failure [1.00ms]\n');
    expect(ports.redHeads([7]).get(7)?.reds[0]?.names).toEqual(['shared failure']);
    expect(ports.redHeads([7]).get(7)?.present).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('each of the newest heads says what it changed by its own commits', () => {
  const root = mkdtempSync(join(tmpdir(), 'head-did-')), seat = join(root, 'seat'), state = join(root, 'state');
  try {
    [A, B, C].forEach((head, i) => {
      const dir = join(seat, 'RES/evidence/PREGATE-RED', `7-${head.slice(0, 12)}-server-${i}`); mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ pr: 7, head, status: 'RED', failure: 'FOCUSED_NEW_FAILURE', steps: [{ name: 'focused', exit: 1 }] }));
      writeFileSync(join(dir, 'focused.raw'), '(fail) x [1.00ms]\n'); utimesSync(dir, 1_800_000_000 + i * 60, 1_800_000_000 + i * 60);
    });
    mkdirSync(join(state, 'loop-agents/fleet-conductor'), { recursive: true }); writeFileSync(join(state, 'loop-agents/fleet-conductor/open-heads.json'), JSON.stringify({ 7: { head: C, at: 1 } }));
    const reds = liveGoalFactPorts(state, seat, args => ({ status: 0, stdout: !args.includes('log') ? `${C}\n${B}\n${A}\n` : args.includes(`${B}..${C}`) ? '' : 'raise the wait\n' })).redHeads([7]).get(7)!;
    expect(reds.reds.map(r => r.did)).toEqual([[], ['raise the wait'], undefined]);
    const text = triesText('LAND-REPAIR-7', reds, [], 4_000);   // source: #64972
    expect(text).toContain('what it changed: only main was merged'); expect(text).toContain('what it changed: raise the wait');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a late receipt of an old head does not hide the present one: the heads stand in the order git knows', () => {
  const root = mkdtempSync(join(tmpdir(), 'head-order-')), seat = join(root, 'seat'), state = join(root, 'state');
  try {
    // The receipts came as B, C, A; the pull request went A, B, C.
    [B, C, A].forEach((head, i) => {
      const dir = join(seat, 'RES/evidence/PREGATE-RED', `7-${head.slice(0, 12)}-server-${i}`); mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ pr: 7, head, status: 'RED', failure: 'FOCUSED_NEW_FAILURE', steps: [{ name: 'focused', exit: 1 }] }));
      writeFileSync(join(dir, 'focused.raw'), '(fail) x [1.00ms]\n'); utimesSync(dir, 1_800_000_000 + i * 60, 1_800_000_000 + i * 60);
    });
    mkdirSync(join(state, 'loop-agents/fleet-conductor'), { recursive: true }); writeFileSync(join(state, 'loop-agents/fleet-conductor/open-heads.json'), JSON.stringify({ 7: { head: C, at: 1 } }));
    const asked: string[][] = [], heads = (status: number) => { const x = liveGoalFactPorts(state, seat, args => { asked.push(args); return { status, stdout: `${C}\n${D}\n${B}\n${A}\n` }; }).redHeads([7]).get(7)!; return [x.present, ...x.reds.map(r => r.head)]; };
    expect(heads(128)).toEqual([true, C, A, B]);
    expect(heads(0)).toEqual([true, C, B, A]);
    expect(heads(0)).toEqual([true, C, B, A]);
    expect(asked.length).toBe(2);   // an answer is kept, a failure is not
    expect(asked[0]).toContain('--no-lazy-fetch');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
