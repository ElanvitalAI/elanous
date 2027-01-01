import { simWorldScenarios as desktopScenarios } from '../desktop/desktop-experience-elanous.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-9F818A349D23-PROOF',
  title: 'Desktop project status uses live turn state',
  async run(ctx) {
    let status = '';
    const recorder = {
      ...ctx.recorder,
      event(kind: string, data?: Readonly<Record<string, unknown>>) {
        if (kind === 'desktop-project.status') status = JSON.stringify(data);
        ctx.recorder.event(kind, data);
      },
    };
    const scene = desktopScenarios.find(item => item.id === 'DESKTOP-EXPERIENCE-ELANOUS');
    if (!scene) return { ok: false, diff: 'Desktop scene is missing', reason: 'desktop scene missing' };
    await scene.run({ ...ctx, recorder });
    if (status !== '{"idle":{"status":"idle","word":"idle"},"active":{"status":"running","word":"working"}}') {
      return { ok: false, diff: `Unexpected project status: ${status}`, reason: 'desktop project status incorrect' };
    }
    return { ok: true };
  },
}];
