import { afterEach, describe, expect, test } from 'bun:test';
import { decide, type Focused, type Receipt } from '../land-graph/land-graph.js';
import { pickSameHeadReceipt, preferReadableRed } from './land-graph-cli.js';

// RECEIPT-PREFER-READABLE (12-03): #42127 held 42127-85a7473c1719-msb1 (msb1 offline) and a fresh 42127-85a7473c1719-gcp3;
// directory order put msb1 first, so the land graph waited «focused raw unreadable» on a head that had a readable receipt.
const rc = (host: string) => ({ dir: `/seat/RES/evidence/PREGATE-GREEN/42127-85a7473c1719-${host}`, host, head: '85a7473c1719fabfdf00d19a43e7c0bb573db96c' } as unknown as Receipt);
const MSB1 = rc('msb1');
const GCP3 = rc('gcp3');
const environment = { ...process.env };
afterEach(() => { process.env = { ...environment }; });
const reads = (ok: Record<string, Focused>) => (r: Receipt): Focused => ok[r.host] ?? 'unreadable';
const never = (): Focused => { throw new Error('host must not be asked'); };

describe('same-head receipt choice prefers one whose focused result can be read', () => {
  test('offline host first in directory order → the readable fresh receipt', () => {
    expect(pickSameHeadReceipt([MSB1, GCP3], () => false, reads({ gcp3: { pass: 4, fail: 0 } }))?.host).toBe('gcp3');
  });
  test('a local raw still wins without asking any host', () => {
    expect(pickSameHeadReceipt([MSB1, GCP3], r => r.host === 'msb1', never)?.host).toBe('msb1');
  });
  test('a swept raw with a step exit counts as readable · nothing readable → the first as before', () => {
    expect(pickSameHeadReceipt([MSB1, GCP3], () => false, reads({ gcp3: { swept: true, exit: 0 } }))?.host).toBe('gcp3');
    expect(pickSameHeadReceipt([MSB1, GCP3], () => false, reads({}))?.host).toBe('msb1');
  });
  test('one receipt or none → no host is asked', () => {
    expect(pickSameHeadReceipt([MSB1], () => false, never)?.host).toBe('msb1');
    expect(pickSameHeadReceipt([], () => false, never)).toBeUndefined();
  });
});

// LAND-RECEIPT-REHOME ② (12-03): an older GREEN on a down office host masked a fresh RED on a cloud host → «focused-unreadable».
describe('a newer readable RED of the same head beats a GREEN stranded on a down host', () => {
  const HEAD = '5d2c850c3ebc0000000000000000000000000000';
  const green = { dir: '/g/42086-5d2c850c3ebc-office-a', host: 'office-a', head: HEAD, focused: ['src/a.test.ts'], rawDir: '/tmp/res-a161-g' } as Receipt;
  const redTsc = { dir: '/r/42086-5d2c850c3ebc-cloud-b', host: 'cloud-b', head: HEAD, focused: ['src/a.test.ts'], rawDir: '/tmp/res-a161-r',
    red: { failed: [{ name: 'changed-tsc', exit: 2 }] } } as Receipt;
  const redFocused = { ...redTsc, dir: '/r/42086-5d2c850c3ebc-cloud-c', host: 'cloud-c', red: { failed: [{ name: 'focused', exit: 1 }] } } as Receipt;
  const launcher = { ...redTsc, dir: '/r/42086-5d2c850c3ebc-cloud-d', host: 'cloud-d', red: { failed: [], failure: 'launcher-exit-before-dispatch' } } as Receipt;
  const AT: Record<string, number> = { 'office-a': 1000, 'cloud-b': 2000, 'cloud-c': 2000, 'cloud-d': 3000 };
  const at = (r: Receipt) => AT[r.host] ?? 0;
  const readableOn = (hosts: string[]) => (r: Receipt) => hosts.includes(r.host);
  test('newer RED with a non-focused red step → RED wins · the decision is pregate-red, not focused-unreadable', () => {
    const won = preferReadableRed(green, [redTsc], { readable: readableOn([]), at });
    expect(won.host).toBe('cloud-b');
    const pr = { number: 42086, head: HEAD, base: 'main', draft: false, state: 'OPEN' as const, title: 't', author: 'TC', files: ['src/a.ts'] };
    const d = decide({ pr, receipt: won, olderReceiptHead: null, focused: 'unreadable', hold: null, security: [], landedBefore: false });
    expect([d.action, d.cls]).toEqual(['refuse', 'pregate-red']);
  });
  test('newer focused RED wins only when its raw is readable', () => {
    expect(preferReadableRed(green, [redFocused], { readable: readableOn(['cloud-c']), at }).host).toBe('cloud-c');
    expect(preferReadableRed(green, [redFocused], { readable: readableOn([]), at }).host).toBe('office-a');
  });
  test('newer merge failure wins over an unreadable green without fetching focused output', () => {
    const conflict = { ...redTsc, red: { failed: [{ name: 'merge-main', exit: 1 }], failure: 'merge-main' } } as Receipt;
    expect(preferReadableRed(green, [conflict], { readable: () => false, at }).host).toBe('cloud-b');
    expect(preferReadableRed(green, [conflict], { readable: r => r.host === 'office-a', at }).host).toBe('office-a');
  });
  test('AUTOPSY-LAND-NO-FOCUSED-STAGE: a newer no-focused-stage RED wins over a GREEN stranded on a down host', () => {
    const redStage = { ...redTsc, dir: '/r/42086-5d2c850c3ebc-cloud-e', host: 'cloud-e', red: { failed: [{ name: 'no-focused-stage', exit: 1 }], failure: 'no-focused-stage' } } as Receipt;
    const won = preferReadableRed(green, [redStage], { readable: () => false, at: (r) => (r.host === 'cloud-e' ? 4000 : at(r)) });
    expect(won.host).toBe('cloud-e');
    const pr = { number: 42086, head: HEAD, base: 'main', draft: false, state: 'OPEN' as const, title: 't', author: 'TC', files: ['src/a.ts'] };
    const d = decide({ pr, receipt: won, olderReceiptHead: null, focused: 'unreadable', hold: null, security: [], landedBefore: false });
    expect([d.action, d.cls]).toEqual(['refuse', 'no-focused-stage']);
  });
  test('a readable GREEN keeps its place · an OLDER RED never wins · a launcher-infra RED never wins', () => {
    expect(preferReadableRed(green, [redTsc], { readable: readableOn(['office-a']), at }).host).toBe('office-a');
    expect(preferReadableRed(green, [redTsc], { readable: readableOn([]), at: r => (r.host === 'office-a' ? 5000 : 2000) }).host).toBe('office-a');
    expect(preferReadableRed(green, [launcher], { readable: readableOn(['cloud-d']), at }).host).toBe('office-a');
  });
});
