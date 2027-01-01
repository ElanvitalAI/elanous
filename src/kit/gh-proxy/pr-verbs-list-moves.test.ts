import { expect, test } from 'bun:test';
import { prRestAnswer, prRestPlan, type RestRun } from './pr-verbs-rest.js';

// The last call of a many-page list asks for the PRs closed last. It proves nothing when it is full and does not reach back to the start.
const answer = (rows: unknown): RestRun => ({ status: 0, stdout: Buffer.from(JSON.stringify(rows)), stderr: Buffer.alloc(0) });
const rows = (from: number, n: number, updated: number) => Array.from({ length: n }, (_, i) => ({ number: from + i, updated_at: new Date(updated).toISOString() }));
const listed = (closed: unknown[]) => {
  const plan = prRestPlan(['pr', 'list', '--limit', '500', '--json', 'number'], { jq: () => null })!;
  const done = [answer(rows(1, 100, 0)), answer(rows(101, 30, 0))];
  expect(plan.next(done)!.join(' ')).toContain('state=closed');
  done.push(answer(closed));
  expect(plan.next(done)).toBeNull();
  return prRestAnswer(plan, done);
};

test('a full page of closed PRs that is all newer than the read is not trusted: gh is asked', () => {
  expect(listed(rows(5000, 100, Date.now()))).toBeNull();
});
test('a full page that reaches back to before the read, and a short page, both stand', () => {
  for (const closed of [[...rows(5000, 99, Date.now()), ...rows(6000, 1, Date.now() - 600_000)], rows(5000, 3, Date.now())]) {
    const said = listed(closed);
    expect(said?.status).toBe(0);
    expect(JSON.parse(String(said!.stdout))).toHaveLength(130);
  }
});
test('a PR we listed that is among them moved the list', () => { expect(listed(rows(40, 1, Date.now()))).toBeNull(); });

test('malformed REST list rows are refused instead of lost or throwing', () => {
  for (const bad of [null, {}, { number: '7' }, { number: 0 }]) {
    const plan = prRestPlan(['pr', 'list', '--json', 'number'], { jq: () => null })!;
    const done = [answer([bad])];
    expect(plan.next(done)).toBeNull();
    expect(prRestAnswer(plan, done)).toBeNull();
    expect(listed([bad])).toBeNull();
  }
});
