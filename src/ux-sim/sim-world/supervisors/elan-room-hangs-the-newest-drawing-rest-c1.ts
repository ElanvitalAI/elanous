import assert from 'node:assert/strict';
import { createDeviceDoor, type DoorSources } from '../../../device-door/door.js';
import { createDeviceList } from '../../../device-door/device-list.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { generateDaemonKeyPair } from '../../../relay/channel.js';
import type { RawWork } from '../../../device-door/what-it-sees.js';
import { simkitPorts } from '../../simkit/isolation.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** C1: four finished drawings leave the three newest in the frames, newest first. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ROOM-HANGS-THE-NEWEST-DRAWING-REST-C1',
  title: 'Four finished drawings leave the three newest in the frames',
  async run(ctx) {
    const four: RawWork[] = ['one', 'two', 'three', 'four'].map((id, n) => ({
      id, text: id, picture: `<svg id="${id}"/>`, status: 'done' as const, start: n + 1, at: n + 1, summary: `${id} done`, seats: [],
    }));
    const sources: DoorSources = { work: async () => four, asks: async () => [], start: async () => '', answer: async () => 'done' };
    const keys = await generateDaemonKeyPair();
    const devices = createDeviceList(ctx.universeRoot);
    const door = createDeviceDoor({ keys, devices, sources, root: ctx.universeRoot, lookMs: 25 });
    const port = door.listen('127.0.0.1', simkitPorts()[0]!);
    const news: LineNews[] = [];
    const line = deviceLine({ address: `127.0.0.1:${port}`, kind: 'appletv', name: 'TV', news: m => news.push(m) });
    const wait = async (f: () => boolean, name: string) => { for (let i = 0; i < 300; i++) { if (f()) return; await Bun.sleep(10); } throw new Error(`timeout: ${name}`); };
    const latest = () => news.filter((m): m is Extract<LineNews, { k: 'work' }> => m.k === 'work').at(-1)?.list ?? [];
    try {
      await wait(() => news.some(m => m.k === 'digits'), 'pairing');
      const code = news.find((m): m is Extract<LineNews, { k: 'digits' }> => m.k === 'digits')!.digits;
      const accepted = door.accept(code, { may: ['see'], titles: true, answers: true });
      assert.equal(accepted.ok, true, `pairing refused: ${JSON.stringify(accepted)}`);
      await wait(() => latest().filter(w => w.result?.kind === 'poster').length === 4, 'four frames');
      const posters = latest().filter(w => w.result?.kind === 'poster').map(w => w.i);
      assert.deepEqual(posters, ['four', 'three', 'two', 'one'], `expected newest-first frames; observed ${JSON.stringify(posters)}`);
      const frames = posters.slice(0, 3);
      assert.deepEqual(frames, ['four', 'three', 'two'], `expected the three newest frames; observed ${JSON.stringify(frames)}`);
      assert.equal(frames.includes('one'), false, 'the oldest finished drawing is not in a frame');
      ctx.recorder.event('three-newest-frames', { posters });
      return { ok: true } as const;
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error));
    } finally { line.stop(); door.close(); }
  },
}];
