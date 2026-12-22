import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runBrowserEscalation, type BrowserAttempt, type BrowserLadderPorts } from '../../../browser-shared/browser-escalation.js';
import { simWorldScenarios } from './GOAL-BROWSER-ESCALATION-LADDER-PROOF.js';

const expected = JSON.parse(readFileSync(join(import.meta.dir, '../../worlds/expect/supervisors/goal-browser-escalation-ladder-proof.json'), 'utf8'));
for (const scene of simWorldScenarios) test(scene.id, async () => {
  expect(expected.entries[`supervisors/${scene.id}`].expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'browser-ladder-'));
  try {
    expect(await scene.run({ universeRoot: root, recorder: { event() {} } } as never)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

const task = { url: 'https://fixture.invalid/', goal: 'Read fixture', readOnly: false };
function rig(status: BrowserAttempt['status'] = 'retryable') {
  const calls: string[] = [];
  const call = async (stage: string): Promise<BrowserAttempt> => { calls.push(stage); return { status }; };
  const ports: BrowserLadderPorts = {
    fetch: () => call('fetch'), recipe: { replay: () => call('recipe'), selfHeal: () => call('selfHeal') },
    explore: () => call('agent'), handoff: async () => { calls.push('handoff'); return { ok: true }; },
  };
  return { calls, ports };
}
test('retryable fetch falls through every rung; repair is spent exactly once', async () => {
  const { calls, ports } = rig();
  const result = await runBrowserEscalation({ ...task, readOnly: true }, ports);
  expect(calls).toEqual(['fetch', 'recipe', 'selfHeal', 'agent', 'handoff']);
  expect(result.rows.every(row => row.reason.length > 0)).toBe(true);
  expect(result.status).toBe('needs-human');
});
test('a blocked recipe cannot be healed or explored', async () => {
  const { calls, ports } = rig('blocked');
  await runBrowserEscalation(task, ports);
  expect(calls).toEqual(['recipe', 'handoff']);
});
test('unknown write outcome goes to a person; failed handoff is never reported delivered', async () => {
  const { calls, ports } = rig();
  ports.recipe!.replay = async () => { calls.push('recipe'); throw new Error('private page content'); };
  ports.handoff = async () => { calls.push('handoff'); throw new Error('offline'); };
  const result = await runBrowserEscalation(task, ports);
  expect(calls).toEqual(['recipe', 'handoff']);
  expect(result.rows.at(-1)?.outcome).toBe('handoff-failed');
  expect(JSON.stringify(result)).not.toContain('private page content');
});

test('a repair wall skips exploration and carries its decision to the human door', async () => {
  const { calls, ports } = rig();
  ports.recipe!.selfHeal = async () => { calls.push('selfHeal'); return { status: 'blocked' }; };
  const result = await runBrowserEscalation(task, ports);
  expect(calls).toEqual(['recipe', 'selfHeal', 'handoff']);
  expect(result.rows.at(-1)?.reason).toBe('Repair stopped at a wall or an uncertain action.');
});
