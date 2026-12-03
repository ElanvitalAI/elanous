import { expect, test } from 'bun:test';
import {
  EXT_CLI_HAND_AGENTS,
  decideExtCliHandWake,
  runExtCliHandWakeWorld,
  type ExtCliHandAgent,
  type ExtCliHandTab,
} from './ext-cli-hand-wake.js';

const FIVE_MIN = 5 * 60 * 1000; // Source: #42106 — five-minute idle bound in the cell done-when.

function tab(over: Partial<ExtCliHandTab> & Pick<ExtCliHandTab, 'id' | 'agent'>): ExtCliHandTab {
  return { promptIdle: true, pending: true, idleMs: 0, ...over };
}

test('EXT-CLI-HAND-NO-WAKE: each external CLI types the next line within 5 minutes when mail or work is pending', () => {
  for (const agent of EXT_CLI_HAND_AGENTS) {
    const decision = decideExtCliHandWake(tab({ id: `${agent}-1`, agent, idleMs: 60_000 }));
    expect(decision.action).toBe('type-next-line');
    if (decision.action !== 'type-next-line') continue;
    expect(decision.agent).toBe(agent);
    expect(decision.withinMs).toBe(FIVE_MIN - 60_000);
    expect(decision.withinMs).toBeLessThanOrEqual(FIVE_MIN);
    expect(decision.line).toContain(agent);
  }
});

test('EXT-CLI-HAND-NO-WAKE: a tab still working, or idle with nothing pending, is not poked', () => {
  expect(decideExtCliHandWake(tab({ id: 'c1', agent: 'codex', promptIdle: false })).action).toBe('hold');
  expect(decideExtCliHandWake(tab({ id: 'c2', agent: 'claude', pending: false }))).toMatchObject({
    action: 'hold', reason: 'nothing-pending',
  });
  expect(decideExtCliHandWake(tab({ id: 'a1', agent: 'agy', idleMs: FIVE_MIN + 1 }))).toMatchObject({
    action: 'hold', reason: 'past-bound',
  });
});

test('EXT-CLI-HAND-NO-WAKE synthetic world: pending idle hands start a turn, leftover idle-with-pending is 0', () => {
  const agents: ExtCliHandAgent[] = ['codex', 'claude', 'agy'];
  const tabs: ExtCliHandTab[] = [
    ...agents.map((agent, i) => tab({ id: `hand-${agent}`, agent, idleMs: (i + 1) * 30_000 })),
    tab({ id: 'busy-codex', agent: 'codex', promptIdle: false, idleMs: 10_000 }),
    tab({ id: 'quiet-agy', agent: 'agy', pending: false, idleMs: 10_000 }),
  ];
  const world = runExtCliHandWakeWorld(tabs);
  expect(world.typed.map((d) => d.action === 'type-next-line' ? d.agent : '')).toEqual(['codex', 'claude', 'agy']);
  expect(world.typed.every((d) => d.action === 'type-next-line' && d.withinMs <= FIVE_MIN && d.withinMs >= 0)).toBe(true);
  expect(world.idleWithPending).toBe(0);
  expect(world.held).toHaveLength(2);
});
