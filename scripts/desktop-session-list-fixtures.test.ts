import { expect, test } from 'bun:test';
import { BASELINE, observe, type Fixture } from './desktop-session-list-fixtures.js';

const alpha = { id: 'alpha', title: 'Alpha', source: 'cli', createdAt: '2020-01-01T00:00:00.000Z', updatedAt: '2020-01-01T00:00:00.000Z', messageCount: 1, preview: '', active: false };
const hidden = { id: 'hidden', title: 'Empty', source: 'cli', createdAt: '2020-01-01T00:00:00.000Z', updatedAt: '2020-01-01T00:00:00.000Z', messageCount: 0, preview: '', active: false };
const child = { id: 'child', title: 'Child', source: 'cli', origin: 'harness', createdAt: '2020-01-01T00:00:00.000Z', updatedAt: '2020-01-01T00:00:00.000Z', messageCount: 1, preview: '', active: false };
const cliAlpha = { id: 'alpha', title: 'Alpha', source: 'cli', provider: 'test', model: 'test', createdAt: '2020-01-01T00:00:00.000Z', updatedAt: '2020-01-01T00:00:00.000Z', messageCount: 1 };
const cliChild = { id: 'child', title: 'Child', source: 'cli', origin: 'harness', provider: 'test', model: 'test', createdAt: '2020-01-01T00:00:00.000Z', updatedAt: '2020-01-01T00:00:00.000Z', messageCount: 1 };
// Literal observations: git archive of BASELINE (the original main fork point), with
// these two fixture files copied in, ran 4/4 cases on the real CLI and API paths.
// The same expectations also passed against origin/main a99c648a39cc37537c49478aa3f293826e28f61a.
// Each row records CLI output and API cards; read-failure is swallowed as empty,
// while outside records --source telegram and includeEmpty/includeHarness independently.
const cases: Array<{ fixture: Fixture; cards: unknown[]; cliRows: unknown[] }> = [
  { fixture: 'representative', cards: [alpha], cliRows: [cliAlpha, cliChild] },
  { fixture: 'empty', cards: [], cliRows: [] },
  { fixture: 'read-failure', cards: [], cliRows: [] },
  { fixture: 'outside', cards: [alpha, hidden, child], cliRows: [] },
];

for (const { fixture, cards, cliRows } of cases) {
  test(`origin/main baseline: ${fixture}`, async () => {
    const actual = await observe(fixture);
    console.log(`REPRO ${JSON.stringify({ comparisonBaseline: BASELINE, observedTree: 'current checkout (not necessarily baseline)', comparisonExcludes: ['temporary directory path', 'response.ts'], ...actual })}`);
    expect(actual.exitCode).toBe(0);
    expect(actual.stdout).toBe(`${JSON.stringify(cliRows, null, 2)}\n`);
    expect(actual.stderr).toBe('');
    expect(actual.status).toBe(200);
    expect(actual.result).toEqual({ ok: true, sessions: cards, total: cards.length });
  }, 90_000);
}
