import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { MIN_MS, type ElanSimEvent } from '../../elan-sim/binder.js';
import { bindGateDeskScale, GATE_DESK_SCALE } from '../../elan-sim/gate-desk-scale.js';
import { runElanSimScene } from '../../elan-sim/run.js';
import { parseElanSimScene } from '../../elan-sim/scene.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');

function parseScene(text: string) {
  const parsed = parseElanSimScene(text);
  if (!parsed.scene) throw new Error(parsed.errors.join('\n'));
  return parsed.scene;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-FADF8BA5AD98E4993BF3-PROOF',
  title: 'gate-desk.scale budget refusal routes card through raiseCard from GUARDIAN to OP',
  async run({ universeRoot, recorder }) {
    const budgetText = readFileSync(join(REPO, 'graphs/loop-agents/gate-desk/GATE-DESK-BUDGET.yaml'), 'utf8');
    const passReceipt = await runElanSimScene(parseScene(budgetText));
    const cardEvent = passReceipt.ticks.flatMap(t => t.events).find(e => e.kind === 'card');
    const zeroActions = passReceipt.ticks.every(t => t.actions.length === 0);

    const wrongFrom = await runElanSimScene(parseScene(budgetText.replace('from: GUARDIAN', 'from: OP')));
    const wrongWhy = wrongFrom.expect.filter(r => !r.pass).map(r => r.why)[0] ?? '';

    const events: ElanSimEvent[] = [];
    let tick = 0;
    const { runners } = bindGateDeskScale(REPO, 'GATE-DESK', {
      job_kind: 'pregate-light',
      queued: 3,
      room: 0,
      guardian: { host: 'synthetic-preflight-host', rate_usd: 1, plan_cap_slots: 4, spend_krw: 10000, cap_krw: 10000, usd_krw: 1400 },
    }, ev => events.push({ ...ev, tick }));
    const stateRoot = join(universeRoot, 'state');
    mkdirSync(stateRoot, { recursive: true });
    const t0 = Date.parse('2026-12-12T03:00:00.000Z');
    tick = 1;
    await runners[GATE_DESK_SCALE]!({ stateRoot, nowMs: t0 } as Parameters<(typeof runners)[string]>[0]);
    tick = 2;
    await runners[GATE_DESK_SCALE]!({ stateRoot, nowMs: t0 + 3 * MIN_MS } as Parameters<(typeof runners)[string]>[0]);

    const actedCount = events.filter(e => e.kind === 'acted').length;
    const refusedCount = events.filter(e => e.tick === 2 && e.kind === 'refused' && e.row === 'scale-up').length;
    const directCard = events.find(e => e.tick === 2 && e.kind === 'card' && e.row === 'scale-up');

    const observed = {
      passVerdict: passReceipt.verdict,
      cardFrom: cardEvent?.from ?? null,
      cardTo: cardEvent?.to ?? null,
      zeroActions,
      wrongVerdict: wrongFrom.verdict,
      wrongWhy,
      actedCount,
      refusedCount,
      directFrom: directCard?.from ?? null,
      directTo: directCard?.to ?? null,
    };
    recorder.event('gate-desk-budget-card', observed);

    if (
      observed.passVerdict !== 'pass' ||
      observed.cardFrom !== 'GUARDIAN' ||
      observed.cardTo !== 'OP' ||
      !observed.zeroActions ||
      observed.wrongVerdict !== 'fail' ||
      !observed.wrongWhy.includes('from=OP') ||
      observed.actedCount !== 0 ||
      observed.refusedCount !== 1 ||
      observed.directFrom !== 'GUARDIAN' ||
      observed.directTo !== 'OP'
    ) {
      return simWorldFailure('gate-desk.scale budget card routing mismatch', JSON.stringify(observed));
    }
    return { ok: true };
  },
}];
