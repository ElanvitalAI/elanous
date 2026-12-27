import { fileURLToPath } from 'node:url';
import { readSimWorldExpectTable } from '../expect-load.js';
import { classifySimWorldOutcome, resolveSimWorldExpectation, judgeSimWorldScenario } from '../expect.js';
import { expect, test } from 'bun:test';
import { simWorldScenarios } from './CONNECT-SAYS-ADDRESS-FAILED.js';
for (const scenario of simWorldScenarios)
    test(scenario.id, async () => {
        const events: unknown[] = [];
        const result = await scenario.run({ seed: 1, recorder: { event: (_kind: string, value: unknown) => events.push(value) } } as never);
        expect(result.ok).toBe(true);
        expect(events).toHaveLength(1);
    });

// Scene assertions alone do not prove that the production expectation registry judges them.
test('CONNECT-SAYS-ADDRESS-FAILED is registered and judged green for both engines', async () => {
    const table = readSimWorldExpectTable(fileURLToPath(new URL('../../worlds/sim-world-expect.json', import.meta.url)));
    for (const scenario of simWorldScenarios) {
        for (const engine of ['legacy', 'graph'] as const) {
            const outcome = await scenario.run({ engine, seed: 1, recorder: { event: () => {} } } as never);
            const actual = classifySimWorldOutcome(outcome);
            const expected = resolveSimWorldExpectation(table, null, 'supervisors', scenario.id, engine);
            expect(judgeSimWorldScenario({ ...expected, actual: actual.actual, observedReason: actual.reason })).toBe('pass');
        }
    }
});
