import { expect, test } from 'bun:test';
import { carryReceipt } from '../../../kit/receipt-carry/index.js';
import { ownIdentity, loadReceiptIdentityPolicy } from '../../../kit/receipt-identity/index.js';
import { GitWorld } from '../../../kit/smart-merge/fixture.js';

const baseShared = ['line1', 'line2', 'line3', 'line4', 'line5', 'line6', 'line7', 'line8'].join('\n') + '\n';

test('C1: parent landed as one commit, then main merged only -> review and check both carry', () => {
  const w = new GitWorld({ 'src/parent.ts': 'export const p = 0;\n', 'src/shared.ts': baseShared });
  try {
    w.onBranch('parent', { 'src/parent.ts': 'export const p = 1;\n' }, 'parent work', 'main');
    const oldHead = w.onBranch('child', { 'src/shared.ts': baseShared.replace('line8', 'line8-child') }, 'child work', 'origin/parent');
    w.l(['fetch', 'origin']);
    const recorded = ownIdentity(w.landRun, oldHead, loadReceiptIdentityPolicy());
    expect(recorded.ok).toBe(true);
    if (!recorded.ok) throw Error(recorded.reason);
    const recordedPatchId = recorded.patchId;
    w.squashLand('parent', 'land parent (#101)');
    const newHead = w.mergeMainInto('child');
    w.l(['fetch', 'origin']);

    const review = carryReceipt({ repo: w.land, stateRoot: w.root, pr: 102, kind: 'review-clear', oldHead, newHead, recordedPatchId });
    const check = carryReceipt({ repo: w.land, stateRoot: w.root, pr: 102, kind: 'pregate-green', oldHead, newHead, recordedPatchId });
    expect(review).toMatchObject({ verdict: 'carry', evidence: { overlap: [] } });
    expect(check).toMatchObject({ verdict: 'carry', evidence: { overlap: [] } });
  } finally { w.dispose(); }
});

test('C2: another PR touched the same file -> review carries, check re-measures', () => {
  const w = new GitWorld({ 'src/parent.ts': 'export const p = 0;\n', 'src/shared.ts': baseShared });
  try {
    w.onBranch('parent', { 'src/parent.ts': 'export const p = 1;\n' }, 'parent work', 'main');
    const oldHead = w.onBranch('child', { 'src/shared.ts': baseShared.replace('line8', 'line8-child') }, 'child work', 'origin/parent');
    w.squashLand('parent', 'land parent (#201)');
    w.onMain({ 'src/shared.ts': baseShared.replace('line1', 'line1-other') }, 'other PR (#202)');
    const newHead = w.mergeMainInto('child');
    w.l(['fetch', 'origin']);

    const review = carryReceipt({ repo: w.land, stateRoot: w.root, pr: 203, kind: 'review-clear', oldHead, newHead });
    const check = carryReceipt({ repo: w.land, stateRoot: w.root, pr: 203, kind: 'pregate-green', oldHead, newHead });
    expect(review).toMatchObject({ verdict: 'carry', evidence: { overlap: ['src/shared.ts'] } });
    expect(check).toMatchObject({ verdict: 'rerun', evidence: { overlap: ['src/shared.ts'] } });
  } finally { w.dispose(); }
});

test('C2: security-4 or review-first shared file changed -> neither carries, marks only changed sensitive part', () => {
  const w = new GitWorld({
    'src/parent.ts': 'export const p = 0;\n',
    'src/shared.ts': baseShared,
    'src/auth/session.ts': baseShared,
    'src/land-graph/gate.ts': baseShared,
  });
  try {
    w.onBranch('parent', { 'src/parent.ts': 'export const p = 1;\n' }, 'parent work', 'main');
    const oldHead = w.onBranch('child', {
      'src/shared.ts': baseShared.replace('line8', 'line8-child'),
      'src/auth/session.ts': baseShared.replace('line8', 'line8-child'),
      'src/land-graph/gate.ts': baseShared.replace('line8', 'line8-child'),
    }, 'child work', 'origin/parent');
    w.squashLand('parent', 'land parent (#301)');
    w.onMain({
      'src/shared.ts': baseShared.replace('line1', 'line1-other'),
      'src/auth/session.ts': baseShared.replace('line1', 'line1-other'),
    }, 'other PR (#302)');
    const newHead = w.mergeMainInto('child');
    w.l(['fetch', 'origin']);

    const review = carryReceipt({ repo: w.land, stateRoot: w.root, pr: 303, kind: 'review-clear', oldHead, newHead });
    const check = carryReceipt({ repo: w.land, stateRoot: w.root, pr: 303, kind: 'pregate-green', oldHead, newHead });
    expect(review.verdict).toBe('rerun');
    expect(review.evidence.rereviewPaths).toEqual(['src/auth/session.ts']);
    expect(check.verdict).toBe('rerun');
  } finally { w.dispose(); }
});

test('E1: conflict resolved with one changed line -> neither receipt carries', () => {
  const w = new GitWorld({ 'src/parent.ts': 'export const p = 0;\n', 'src/shared.ts': baseShared });
  try {
    w.onBranch('parent', { 'src/parent.ts': 'export const p = 1;\n' }, 'parent work', 'main');
    const oldHead = w.onBranch('child', { 'src/shared.ts': baseShared.replace('line2', 'line2-child') }, 'child work', 'origin/parent');
    w.squashLand('parent', 'land parent (#401)');
    w.onMain({ 'src/shared.ts': baseShared.replace('line2', 'line2-other') }, 'other PR (#402)');

    w.a(['fetch', '-q', 'origin']);
    w.checkout('child');
    w.a(['reset', '-q', '--hard', 'origin/child']);
    const merge = w.authorRun(['merge', '-q', '--no-edit', 'origin/main']);
    expect(merge.status).not.toBe(0);
    w.write({ 'src/shared.ts': baseShared.replace('line2', 'line2-resolved') });
    const newHead = w.commit('resolve conflict');
    w.a(['push', '-q', 'origin', 'child']);
    w.l(['fetch', 'origin']);

    expect(carryReceipt({ repo: w.land, stateRoot: w.root, pr: 403, kind: 'review-clear', oldHead, newHead }).verdict).toBe('rerun');
    expect(carryReceipt({ repo: w.land, stateRoot: w.root, pr: 403, kind: 'pregate-green', oldHead, newHead }).verdict).toBe('rerun');
  } finally { w.dispose(); }
});

test('E2: landed parent head not found among ancestors -> no carry (fail closed)', () => {
  const w = new GitWorld({ 'src/shared.ts': baseShared });
  try {
    const oldHead = w.onBranch('child', { 'src/shared.ts': baseShared.replace('line8', 'line8-child') }, 'child work', 'main');
    w.onMain({ 'src/shared.ts': baseShared.replace('line1', 'line1-other') }, 'unrelated main PR (#501)');
    const newHead = w.mergeMainInto('child');
    w.l(['fetch', 'origin']);

    expect(carryReceipt({ repo: w.land, stateRoot: w.root, pr: 502, kind: 'review-clear', oldHead, newHead }).verdict).toBe('rerun');
    expect(carryReceipt({ repo: w.land, stateRoot: w.root, pr: 502, kind: 'pregate-green', oldHead, newHead }).verdict).toBe('rerun');
  } finally { w.dispose(); }
});
