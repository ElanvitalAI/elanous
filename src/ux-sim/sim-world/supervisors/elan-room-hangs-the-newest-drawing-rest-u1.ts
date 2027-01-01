import { createDeviceDoor, type DoorSources } from '../../../device-door/door.js';
import { createDeviceList } from '../../../device-door/device-list.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { generateDaemonKeyPair } from '../../../relay/channel.js';
import type { RawWork } from '../../../device-door/what-it-sees.js';
import { simkitPorts } from '../../simkit/isolation.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ROOM-HANGS-THE-NEWEST-DRAWING-REST-U1', title: 'The door sends current drawings to the TV',
  async run(ctx) {
    const work: RawWork[] = ['one', 'two', 'three', 'four'].map((id, n) => ({ id, text: id, picture: `<svg>${id}</svg>`, status: 'done', start: n + 1, summary: '', seats: [] }));
    const sources: DoorSources = { work: async () => work, asks: async () => [], start: async () => '', answer: async () => 'done' };
    const keys = await generateDaemonKeyPair();
    const devices = createDeviceList(ctx.universeRoot);
    const door = createDeviceDoor({ keys, devices, sources, root: ctx.universeRoot, lookMs: 25 });
    const port = door.listen('127.0.0.1', simkitPorts()[0]!);
    const news: LineNews[] = [];
    const line = deviceLine({ address: `127.0.0.1:${port}`, kind: 'appletv', name: 'TV', news: m => news.push(m) });
    const wait = async (f: () => boolean, name: string) => { for (let i = 0; i < 300; i++) { if (f()) return; await Bun.sleep(10); } throw new Error(`timeout: ${name}`); };
    const posters = () => news.filter((m): m is Extract<LineNews, { k: 'work' }> => m.k === 'work').at(-1)?.list.filter(w => w.result?.kind === 'poster').map(w => w.i).join(',');
    try {
      await wait(() => news.some(m => m.k === 'digits'), 'pairing');
      const code = news.find((m): m is Extract<LineNews, { k: 'digits' }> => m.k === 'digits')!.digits;
      const accepted = door.accept(code, { may: ['see'], titles: true, answers: true });
      if (!accepted.ok) throw new Error(`pairing refused: ${accepted.why}`);
      await wait(() => posters() === 'four,three,two,one', 'four drawings');
      work.splice(1, 1);
      await wait(() => posters() === 'four,three,one', 'remaining drawings');
      return { ok: true };
    } catch (e) { return { ok: false, diff: `${String(e)}; posters=${posters()}` }; }
    finally { line.stop(); door.close(); }
  },
}];
