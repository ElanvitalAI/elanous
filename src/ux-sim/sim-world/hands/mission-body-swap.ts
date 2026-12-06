import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMissionOutStore, runMissionOutWorker } from '../../../agent-mission/mission-out.js';
import { readMissionWorkerEvents } from '../../../agent-mission/mission-worker-events.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MISSION-BODY-SWAP',
  title: 'A mission start failure hands the same mission to the next body',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'mission-body-swap');
    mkdirSync(root, { recursive: true });
    const store = createMissionOutStore(root);
    const mission = store.create({ agent: 'agy', prompt: 'same work', cwd: root, outputPath: join(root, 'out.tmp'), targetOutputPath: join(root, 'out.md') });
    const calls: Array<{ body: string; prompt: string; cwd: string; id: string }> = [];
    await runMissionOutWorker(root, mission.missionId, async (record, prompt) => {
      calls.push({ body: record.agent, prompt, cwd: record.cwd, id: record.missionId });
      if (record.agent === 'agy') return { code: 1, stderr: 'ACP handshake timeout', failureClass: 'timeout-at-handshake', turns: 0 };
      writeFileSync(record.outputPath, 'finished');
      return { code: 0 };
    }, { bodyOrder: first => [first, 'codex', 'claude'] });
    const result = store.read(mission.missionId);
    const swaps = readMissionWorkerEvents(root, mission.missionId).filter(row => row.event.kind === 'tool' && row.event.name === 'body.swapped');
    const observed = { calls, status: result?.status, tried: result?.tried, swaps };
    ctx.recorder.event('mission-body-swap', observed);
    const ok = result?.status === 'completed' && calls.length === 2 && calls[0]?.body === 'agy' && calls[1]?.body === 'codex'
      && calls[0]?.prompt === calls[1]?.prompt && calls.every(c => c.cwd === root && c.id === mission.missionId)
      && result.tried?.length === 2 && result.tried[0]?.class === 'timeout-at-handshake' && result.tried[1]?.class === 'completed'
      && swaps.length === 1;
    return ok ? { ok: true } : { ok: false, reason: 'mission fallback receipt mismatch', diff: JSON.stringify(observed) };
  },
}];
