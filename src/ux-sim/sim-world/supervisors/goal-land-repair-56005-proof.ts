// The budget cap is enforced by GUARDIAN; decision-routing.yaml assigns budget-over to OP.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseElanSimScene } from '../../elan-sim/scene.js';
import { runElanSimScene } from '../../elan-sim/run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-56005-PROOF',
  title: 'Budget refusal follows OP decision routing',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const text = readFileSync(join(repo, 'graphs/loop-agents/gate-desk/GATE-DESK-BUDGET.yaml'), 'utf8');
    const parsed = parseElanSimScene(text);
    if (!parsed.scene) return simWorldFailure(`budget scene invalid: ${parsed.errors.join('; ')}`);
    const receipt = await runElanSimScene(parsed.scene, { universeRoot: ctx.universeRoot });
    const events = receipt.ticks.flatMap(t => t.events);
    const cards = events.filter(e => e.kind === 'card' && e.row === 'scale-up');
    if (receipt.verdict !== 'pass') return simWorldFailure(`budget scene verdict: ${receipt.verdict}`);
    if (cards.length !== 1 || cards[0]?.from !== 'GUARDIAN' || cards[0]?.to !== 'OP') return simWorldFailure(`expected one GUARDIAN to OP card, got ${JSON.stringify(cards)}`);
    if (events.filter(e => e.kind === 'refused' && e.row === 'scale-up').length !== 1 || events.some(e => e.kind === 'acted')) return simWorldFailure('expected one refusal and no actions');
    const wrong = parseElanSimScene(text.replace('from: GUARDIAN', 'from: OP'));
    if (!wrong.scene) return simWorldFailure('wrong sender scene invalid');
    const negative = await runElanSimScene(wrong.scene, { universeRoot: ctx.universeRoot });
    if (negative.verdict !== 'fail' || !negative.expect.some(r => !r.pass && r.why.includes('from=OP'))) return simWorldFailure('wrong sender was not rejected');
    ctx.recorder.event('budget-owner', { from: cards[0].from, to: cards[0].to });
    return { ok: true };
  },
}];
