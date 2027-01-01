import { join } from 'node:path';
import { runSimWorldPackInProcess, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-82C5BAF38DDC66A7B250-REST-REMAINING',
  title: 'Browser auto-open seed 1 and private handoff note remain correct',
  async run(ctx) {
    const auto = await runSimWorlds({ worldId: 'browser', only: 'BROWSER-DEFAULT-TOOL-CHAT-AUTOOPEN',
      engine: 'graph', seed: 1, runId: 'autoopen-proof', stateRoot: join(ctx.universeRoot, 'autoopen'),
      expectBaseFile: null, isolate: 'inline' });
    const autoRows = auto.scenarios.map(row => [row.scenario, row.actual, row.verdict, row.diffFirstLine]);
    ctx.recorder.event('browser.autoopen.proof', { rows: autoRows });
    if (JSON.stringify(autoRows) !== JSON.stringify([['BROWSER-DEFAULT-TOOL-CHAT-AUTOOPEN', 'pass', 'pass', null]])) {
      return { ok: false, diff: `auto-open seed 1: ${JSON.stringify(autoRows)}` };
    }
    const handoff = await runSimWorldPackInProcess({ world: 'browser', seed: 1, engine: 'legacy',
      only: 'BROWSER-HANDOFF-RESUME-CARD', runDir: join(ctx.universeRoot, 'handoff'),
      packRoot: SIM_WORLD_PACK_ROOT, expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/browser/handoff-resume.json'),
      expectBaseFile: null });
    const handoffRows = handoff.rows.map(row => [row.scenario, row.verdict, row.diffFirstLine]);
    ctx.recorder.event('browser.handoff.proof', { rows: handoffRows });
    if (JSON.stringify(handoffRows) !== JSON.stringify([['BROWSER-HANDOFF-RESUME-CARD', 'pass', null]])) {
      return { ok: false, diff: `handoff seed 1: ${JSON.stringify(handoffRows)}` };
    }
    return { ok: true };
  },
}];
