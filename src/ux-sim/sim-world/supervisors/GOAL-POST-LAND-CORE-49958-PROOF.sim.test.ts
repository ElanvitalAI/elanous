// Real inbox close and sweep doors against temporary conductor ledgers.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { conductorDir } from '../../../kit/failure-inbox/close-evidence.js';
import { bulkCloseFailures, closeFailure, failures, recordFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
const now = Date.parse('2026-12-22T05:00:00Z');
let root: string;
let previousSeatState: string | undefined;
beforeEach(() => {
 root = mkdtempSync(join(tmpdir(), 'post-land-49958-'));
 mkdirSync(conductorDir(root), { recursive: true });
 // The close door verifies receipts against the conductor's repository, not cwd.
 previousSeatState = process.env.ELANOUS_SEAT_STATE;
 process.env.ELANOUS_SEAT_STATE = join(root, 'seat-state');
 mkdirSync(process.env.ELANOUS_SEAT_STATE, { recursive: true });
 mkdirSync(join(root, 'seats'), { recursive: true });
 symlinkSync(process.cwd(), join(root, 'seats', 'OP'), 'dir');
});
afterEach(() => {
 if (previousSeatState === undefined) delete process.env.ELANOUS_SEAT_STATE;
 else process.env.ELANOUS_SEAT_STATE = previousSeatState;
 rmSync(root, { recursive: true, force: true });
});
const goal = (s: string) => `FU-RECOVERY-${s.repeat(20)}`;
const fail = (s: string) => recordFailure(`test/a.test.ts > ${s}`, { kind: 'test', ref: `test/a.test.ts > ${s}`, goalId: goal(s), evidence: 'failure' }, root, now);
const ledger = () => join(conductorDir(root), 'ledger.json');
const read = () => JSON.parse(readFileSync(ledger(), 'utf8'));
const write = (x: unknown) => writeFileSync(ledger(), JSON.stringify(x));
test('close merge retires the goal while holding the conductor lock without re-locking', async () => {
 const kept = fail('A'), other = fail('B');
 write({ batches: {}, pregates: {}, goals: { [goal('A')]: { id: goal('A'), status: 'verified', why: `failure-inbox ${kept}` }, [goal('B')]: { id: goal('B'), status: 'verified', why: `failure-inbox ${other}` } } });
 await closeFailure(other, `merged-into ${kept}`, root, now);
 expect(failures(root).find(x => x.id === other)).toMatchObject({ status: 'closed', proof: `merged-into ${kept}` });
 expect(read().goals[goal('B')].status).toBe('done');
});
test('single verified test green closes a failure without retiring its placed recovery goal', async () => {
 const id = fail('A');
 write({ batches: {}, pregates: {}, goals: { [goal('A')]: { id: goal('A'), status: 'placed', host: 'host-1', why: `failure-inbox ${id}` } } });
 const receipt = join(root, 'placed-receipt.json');
 const main = execFileSync('git', ['rev-parse', 'origin/main'], { encoding: 'utf8' }).trim();
 writeFileSync(receipt, JSON.stringify({ file: 'test/a.test.ts', main, host: 'sim-host', cases: { 'test/a.test.ts > A': 'pass' } }));
 await expect(closeFailure(id, 'test green ' + join(root, 'missing.json'), root, now)).rejects.toThrow('Unreadable test receipt');
 expect(failures(root).find(x => x.id === id)?.closed).toBeUndefined();
 const bulk = await bulkCloseFailures([id], 'test green ' + receipt, false, root, now);
 expect(bulk[0]).toMatchObject({ status: 'refused', error: 'Error: Recovery goal still active or owned elsewhere' });
 const result = await closeFailure(id, 'test green ' + receipt, root, now);
 expect(result).toMatchObject({ status: 'closed', proof: 'test green ' + receipt });
 expect(read().goals[goal('A')]).toMatchObject({ status: 'placed', host: 'host-1' });
 await expect(closeFailure(id, 'test green ' + receipt, root, now)).rejects.toThrow('Recovery goal still active or owned elsewhere');
 expect(read().goals[goal('A')]).toMatchObject({ status: 'placed', host: 'host-1' });
});
test('sweep reaps only idle closed goals, never placed, PR or host work', async () => {
 const ids = ['A','B','C','D'].map(fail);
 write({ batches: {}, pregates: {}, goals: Object.fromEntries(ids.map((id,i) => [goal('ABCD'[i]!), { id: goal('ABCD'[i]!), status: 'verified', why: `failure-inbox ${id}` }])) });
 const receipt = join(root, 'test-receipt.json');
 const main = execFileSync('git', ['rev-parse', 'origin/main'], { encoding: 'utf8' }).trim();
 writeFileSync(receipt, JSON.stringify({ file: 'test/a.test.ts', main, host: 'sim-host', cases: Object.fromEntries(['A','B','C','D'].map(s => [`test/a.test.ts > ${s}`, 'pass'])) }));
 for (const id of ids) await closeFailure(id, 'test green ' + receipt, root, now);
 const l = read();
 Object.assign(l.goals[goal('A')], { status: 'verified' });
 Object.assign(l.goals[goal('B')], { status: 'placed' });
 Object.assign(l.goals[goal('C')], { status: 'verified', pr: 42 });
 Object.assign(l.goals[goal('D')], { status: 'verified', host: 'host-1' });
 write(l);
 await sweepFailures(root, now + 1000, { brain: async () => 'P0 long STRUCTURAL', register() {} });
 const g = read().goals;
 expect(g[goal('A')].status).toBe('done');
 expect(g[goal('B')].status).toBe('placed');
 expect(g[goal('C')]).toMatchObject({ status: 'verified', pr: 42 });
 expect(g[goal('D')]).toMatchObject({ status: 'verified', host: 'host-1' });
});
