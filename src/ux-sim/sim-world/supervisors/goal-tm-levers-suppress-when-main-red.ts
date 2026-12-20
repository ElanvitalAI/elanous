// TM-LEVERS-SUPPRESS-WHEN-MAIN-RED. TC flow sim S5: main itself is the front red, and TRAIN-MANAGER still pulled
// land-order-pin and land-stack-rebind. Neither moves a number main refuses. The repair lane stays — that is the
// lane that turns main green. Drives the shipped self-breach door (selfBreachTick) with the shipped lever table.
//   C1 — held upstream:land → the order pin and the stack rebind are skipped, the repair lane is pulled
//   E1 — the same breach with no held key pulls the order pin (the defect)
//   E2 — an earlier front (upstream:hands) still holds every lever
import { selfBreachTick, type FlowRead, type SelfLever } from '../../../kit/elan-organ/self-breach-act.js';
import type { SimWorldScenario } from '../types.js';

const scene = 'GOAL-TM-LEVERS-SUPPRESS-WHEN-MAIN-RED-PROOF';
const actor = 'TRAIN-MANAGER';
const at = new Date('2026-12-18T06:40:00Z');

const flow = (held?: string): FlowRead => ({ kpi: 'train_throughput', dir: 'at_least', value: held ? null : 4, target: 30, ...(held ? { held } : {}) });

function levers(pulled: string[]): Record<string, SelfLever> {
  const one = (name: string): SelfLever => ({ pull: () => { pulled.push(name); return { ok: true, why: `${name} pulled` }; } });
  return { 'land-order-pin': one('land-order-pin'), 'land-repair-lane': one('land-repair-lane'), 'land-stack-rebind': one('land-stack-rebind') };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: scene,
  title: 'main is the front red → order pin and stack rebind stay, the repair lane pulls',
  async run(ctx) {
    const fails: string[] = [];
    const root = ctx.universeRoot;

    const kept: string[] = [];
    const green = selfBreachTick({ stateRoot: `${root}/green`, actor, now: at, flow: flow('upstream:land'), levers: levers(kept) });
    ctx.recorder.event('tm-levers.main-red', { pulled: kept, skipped: green.skipped.map(s => s.lever) });
    const skipped = green.skipped.map(s => `${s.lever}:${s.why}`).join(' | ');
    if (kept.join() !== 'land-repair-lane' || green.pulled[0]?.lever !== 'land-repair-lane')
      fails.push(`C1 main red pulled ${kept.join() || 'nothing'} — want only land-repair-lane`);
    if (!/land-order-pin:main is the front red/.test(skipped) || !/land-stack-rebind:main is the front red/.test(skipped))
      fails.push(`C1 skip reasons ${skipped}`);

    const defect: string[] = [];
    const red = selfBreachTick({ stateRoot: `${root}/red`, actor, now: at, flow: flow(), levers: levers(defect) });
    ctx.recorder.event('tm-levers.no-key', { pulled: defect });
    if (defect[0] !== 'land-order-pin' || red.pulled[0]?.lever !== 'land-order-pin')
      fails.push(`E1 no held key pulled ${defect.join() || 'nothing'} — the order pin must pull (the defect)`);

    const earlier: string[] = [];
    const hands = selfBreachTick({ stateRoot: `${root}/hands`, actor, now: at, flow: flow('upstream:hands'), levers: levers(earlier) });
    ctx.recorder.event('tm-levers.earlier-front', { pulled: earlier, held: hands.flow?.held ?? null });
    if (earlier.length || hands.pulled.length || hands.flow?.value !== null)
      fails.push(`E2 an earlier front pulled ${earlier.join() || 'a lever'} — every lever stays`);

    return fails.length ? { ok: false, diff: fails.join(' · ') } : { ok: true };
  },
}];
