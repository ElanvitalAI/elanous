import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as pauseScenarios } from './GUEST-DAY-PAUSE-ALL-SCREENS.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-62820-PROOF',
  title: 'Guest rules and screen pause work together',
  async run(ctx) {
    const existing = await pauseScenarios[0]!.run(ctx);
    if (!existing.ok) return existing;
    const dir = join(ctx.universeRoot, 'pause-with-rules');
    mkdirSync(dir, { recursive: true });
    const news: LineNews[] = [];
    let door: ReturnType<typeof createDeviceDoor> | undefined;
    let stop: (() => void) | undefined;
    try {
      door = createDeviceDoor({ keys: await doorKeys(dir), devices: createDeviceList(dir), root: dir, lookMs: 15,
        sources: { work: async () => [], asks: async () => [], start: async () => 'started', answer: async () => 'done' },
        rules: { greeting: () => ({ welcome: () => ({ invite: ['Welcome, guest.'] }) }) } });
      door.pause('Please wait.');
      const port = door.listen('127.0.0.1', 0);
      const line = deviceLine({ address: `127.0.0.1:${port}`, kind: 'ipad', name: 'Guest screen', news: m => news.push(m) });
      stop = line.stop;
      const wait = async (kind: string) => {
        for (let n = 0; n < 600; n++) { const m = news.find(item => item.k === kind); if (m) return m; await Bun.sleep(10); }
        throw new Error(`No ${kind} received`);
      };
      const digits = await wait('digits');
      if (digits.k !== 'digits' || !door.accept(digits.digits, { may: ['see', 'say'], titles: true, answers: true }).ok) throw new Error('The screen could not join');
      const welcome = await wait('welcome');
      if (welcome.k !== 'welcome' || JSON.stringify(welcome.invite) !== JSON.stringify(['Welcome, guest.'])) throw new Error('The guest rule was lost from the welcome');
      const pause = await wait('pause');
      if (pause.k !== 'pause' || pause.text !== 'Please wait.') throw new Error('The joining screen was not paused');
      if (news.some(m => m.k === 'work')) throw new Error('Work leaked before resume');
      door.resume();
      await wait('resume');
      await wait('work');
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { stop?.(); door?.close(); }
  },
}];
