// kit/res-organs/world-chaos — the chaos door `guardian-world` (CHAOS-ARMY-HARNESS stage 1 · 대표 12-09 09:1x · OP 10:2x «#44534/#44547 행동을 몽키
//문에 연결해 GREEN 수를 올려라 · 장면 = 완료 증명»). One door for every guardian world-row monkey: the monkey's `inject.scene` names a scene
// in ./world-scenes.ts (G1…G20). Per pulse (tick) the SHIPPED healer runs: worldRows reads the injected world → a row ⊕ a choice in the
// guardian's vocabulary = detected (GUARDIAN) · the brain's pick runs on the NEXT pulse (the pulse takes last turn's picks first) — or at
// once when memory already holds the action as a reflex (learned.md «[world:<action>]») · the door's effect = the scene's heal · the
// healed outcome is a lesson in the universe's guardian memory (learnFromOutcomes) → a reinjection heals one pulse earlier (MTTR ↓).
// Structural DoorRun shape (src/kit/chaos-drill/doors.ts) — no import of the chaos kit here.
import { worldRows, reflexPicks, type WorldInput } from './world-rows.js';
import { POLICY, SCENES, calm } from './world-scenes.js';

export interface WorldDoorRun {
  tick(t: number, now: Date): Promise<{ detected: string | null; healed: string | null; note: string }>;
  rollback(): void;
  readonly memoryFiles: readonly string[];
}
export async function guardianWorldDoor(root: string, inject: Readonly<Record<string, unknown>>, _t0: Date): Promise<WorldDoorRun> {
  const scene = SCENES.find(s => s.id === inject.scene);
  if (!scene) throw new Error(`guardian-world: scene ${String(inject.scene)} not in kit/res-organs/world-scenes.ts`);
  if (!scene.heal || !scene.expect.choice) throw new Error(`guardian-world: scene ${scene.id} has no guardian act (incident-only)`);
  const live = await import('./world-rows-live.js');
  const { join } = await import('node:path');
  const [action, target] = [scene.expect.choice.slice(0, scene.expect.choice.indexOf(' ')), scene.expect.choice.slice(scene.expect.choice.indexOf(' ') + 1)];
  let world: WorldInput = scene.inject(calm());
  let picked: string | null = null;   // the brain's pick of the last pulse (runs this pulse)
  let healedAt: string | null = null;
  const home = join(root, 'loop-agents', 'guardian');
  return {
    memoryFiles: [join(home, 'lessons.jsonl'), join(home, 'knowhow', 'learned.md')],
    async tick(_t, now) {
      if (healedAt) return { detected: 'GUARDIAN', healed: 'GUARDIAN', note: `healed ${healedAt}` };
      const res = worldRows(world, POLICY);
      const offered = res.choices.find(c => c.action === action && c.target === target);
      if (!offered) return { detected: null, healed: null, note: `no ${scene.expect.choice} in the table (${res.choices.map(c => `${c.action} ${c.target}`).join(',') || '-'})` };
      const reflex = reflexPicks([offered], live.learnedReflexes(root), POLICY.learn.reflexActions).now.length > 0;
      if (reflex || picked === scene.expect.choice) {
        world = scene.heal!(world);
        const at = now.toISOString();
        live.appendAct(root, { at, action, target, ok: true, line: `[chaos ${scene.id}] ${reflex ? 'reflex' : 'brain pick'}`, via: reflex ? 'auto' : 'brain' });
        const after = worldRows(world, POLICY);
        if (after.demand === 0) {
          healedAt = at;
          live.learnFromOutcomes(root, [{ at, action, target, actAt: at, outcome: 'healed' }], POLICY.learn.promoteAfter, now);
          return { detected: 'GUARDIAN', healed: 'GUARDIAN', note: `${scene.expect.choice} → healed (${reflex ? 'reflex from memory' : 'brain pick of the last pulse'})` };
        }
        return { detected: 'GUARDIAN', healed: null, note: `${scene.expect.choice} ran — still ${after.choices.map(c => `${c.action} ${c.target}`).join(',')}` };
      }
      picked = scene.expect.choice ?? null;   // this pulse's brain turn picks it from the closed table · it runs next pulse
      return { detected: 'GUARDIAN', healed: null, note: `table offers ${scene.expect.choice} · brain picks it (runs next pulse)` };
    },
    rollback() { world = calm(); },
  };
}
