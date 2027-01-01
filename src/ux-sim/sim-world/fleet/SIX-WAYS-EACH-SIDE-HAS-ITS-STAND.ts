import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { captainWithFailedStage, simWorldScenarios as teamScenes } from '../supervisors/union-pattern-teammates.js';
import { stringify } from 'yaml';
import { dispatchWorkTogether } from '../../../skills/tools/work-together.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldFailure } from '../types.js';

const id = 'SIX-WAYS-EACH-SIDE-HAS-ITS-STAND';
const moveFact = 'The new office is near the railway station';
const stayFact = 'The current lease has two years left';
const defeat = 'The landlord will waive the remaining lease';
const doc = (withStands: boolean) => stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'office-debate' }, spec: {
  goal: `Should we move the office? Facts: ${moveFact}; ${stayFact}; ${defeat}.`,
  bodies: { same: { needs: { verbs: ['make'] } } },
  topology: { pattern: 'group-chat', members: [
    { name: 'chair', body: 'same' },
    { name: 'move', body: 'same', ...(withStands ? { standsFor: 'move the office' } : {}) },
    { name: 'stay', body: 'same', ...(withStands ? { standsFor: 'stay in the office' } : {}) },
  ], chair: 'chair', maxTurns: 6, decide: 'weigh the evidence' },
} });

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id, title: 'Each side has a stand, without inventing facts', async run(ctx) {
  const context = { surface: 'chat', agentDepth: 0, agentCwd: ctx.universeRoot } as const;
  const run = async (withStands: boolean) => {
    const prompts: string[] = [];
    const result = await dispatchWorkTogether({ document: doc(withStands), why: 'person-chose' }, context, { launch: async ({ task }: { task: { prompt: string } }) => {
      const prompt = task.prompt; prompts.push(prompt);
      const turn = prompts.length;
      const answer = turn === 1 ? { answer: 'I will weigh the evidence.', newFacts: ['Office decision'] }
        : turn === 2 ? { answer: `Move: ${moveFact}.`, newFacts: [moveFact] }
        : turn === 3 ? { answer: `Stay: ${stayFact}. I give way because ${defeat}.`, newFacts: [stayFact, defeat] }
        : { answer: 'Move', newFacts: [], decision: { choice: `Move. ${moveFact}. Stay: ${stayFact}. The stay member gave way because ${defeat}.`, evidence: defeat, openDoubt: 'Whether the railway access is useful to staff' } };
      return { ok: true, output: JSON.stringify(answer) };
    } } as any);
    return { result, prompts };
  };
  const current = await run(true);
  const observed = JSON.stringify(current);
  const check = (pass: boolean, expected: string) => pass ? undefined : simWorldFailure(`Expected ${expected}; observed ${observed}`);
  const prompts = current.prompts;
  const checks = [
    check(current.result.ok && prompts.length === 4, 'a decision after both sides speak'),
    check(!!prompts[0]?.includes('no assigned stand') && prompts[0].includes('Weigh'), 'an impartial chair without a stand'),
    check(!!prompts[1]?.includes('Your assigned stand is "move the office"') && !prompts[1].includes('Your assigned stand is "stay in the office"'), 'the move member receives only its own stand'),
    check(!!prompts[2]?.includes('Your assigned stand is "stay in the office"') && prompts[2].includes('specific fact') && prompts[2].includes('do not invent facts'), 'the stay member receives its stand, must name a defeating fact and not invent facts'),
    check(!!prompts[3]?.includes(moveFact) && prompts[3].includes(stayFact) && prompts[3].includes(defeat), 'the chair receives both arguments and the concession fact before deciding'),
    check(JSON.stringify(current.result).includes(`gave way because ${defeat}`), 'the result retains the concession and its fact'),
  ];
  const failed = checks.find(Boolean); if (failed) return failed;
  const legacy = await run(false);
  if (!legacy.result.ok || legacy.prompts.some(p => p.includes('Your assigned stand') || p.includes('no assigned stand')) || JSON.stringify((legacy.result as any).record?.debate) !== JSON.stringify((current.result as any).record?.debate)) return simWorldFailure(`Expected a fieldless document to retain the legacy prompts and result; observed ${JSON.stringify(legacy)}`);
  ctx.recorder.event(id, { result: current.result, prompts: current.prompts, legacy: legacy.result });
  return { ok: true };
} }, {
  id: 'GOAL-LAND-REPAIR-64264-PROOF',
  title: 'Team reports and failed stage recording preserve the real captain outcome',
  async run(ctx) {
    for (const id of ['GOAL-UNION-PATTERN-TEAMMATES-PROOF', 'UNION-TEAM-HOST-LOST']) {
      const scene = teamScenes.find(item => item.id === id);
      if (!scene) return simWorldFailure(`Missing teammate scene: ${id}`);
      const outcome = await scene.run(ctx);
      if (!outcome.ok) return outcome;
    }
    const root = join(ctx.universeRoot, 'stage-failure-proof');
    mkdirSync(root, { recursive: true });
    const actual = await captainWithFailedStage(root);
    const receipt = JSON.parse(readFileSync(join(root, 'union-receipts.jsonl'), 'utf8').trim());
    if (!actual.result.ok || actual.starts !== 6 || actual.prs !== 1 || actual.leases !== 0 ||
        (actual.result as { runId?: string }).runId !== 'stage-failure' || receipt.runId !== 'stage-failure' || receipt.status !== 'PASS' ||
        (actual.result as { stageWarning?: string }).stageWarning !== 'Stage recording failed: Error: synthetic stage storage unavailable') {
      return simWorldFailure(`Captain outcome or receipt did not match: ${JSON.stringify({ actual, receipt })}`);
    }
    ctx.recorder.event('land-repair-64264', { result: actual.result, starts: actual.starts, prs: actual.prs, leases: actual.leases, receipt });
    return { ok: true };
  },
}];
