// ROOM-THING-READERS — read current room state from played Hue and screen devices.
import assert from 'node:assert/strict';
import { pressRoomThing } from '../../../home/room-things.js';
import { readRoomThings } from '../../../nexus/api/room-things-readers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ROOM-THING-READERS',
  title: 'Room readers list supported devices and states',
  async run(ctx) {
    const credential = { address: '192.168.1.2', bridgeId: '001788fffe123456', key: 'sim-hue-key-12345' };
    const lights: Record<string, { name: string; state: { on: boolean; reachable: boolean } }> = {
      '1': { name: 'Desk Lamp', state: { on: false, reachable: true } },
      '2': { name: 'Floor Lamp', state: { on: false, reachable: true } },
      '3': { name: 'Unpowered Lamp', state: { on: false, reachable: false } },
    };
    const fetcher = async (url: string, init?: RequestInit): Promise<Response> => {
      const path = new URL(url).pathname;
      if ((init?.method ?? 'GET') === 'GET' && path === '/api/sim-hue-key-12345') return Response.json({
        config: { bridgeid: '001788fffe123456' },
        groups: { '1': { name: 'Study', type: 'Room', lights: ['1', '2', '3'], sensors: ['s'] }, '2': { name: 'Hall', type: 'Room', lights: [] } },
        lights, sensors: { s: { name: 'Door lock', type: 'lock', config: { reachable: true } } },
      });
      const match = /^\/api\/sim-hue-key-12345\/lights\/([12])\/state$/u.exec(path);
      if (match && init?.method === 'PUT') {
        const on = (JSON.parse(String(init.body)) as { on: boolean }).on;
        lights[match[1]!]!.state.on = on;
        return Response.json([{ success: { on } }]);
      }
      return new Response('not found', { status: 404 });
    };
    const hue = { credential, fetch: fetcher };
    const readScreens = async () => [
      { id: 'tv', roomId: '2', name: 'Hall Screen', kind: 'screen', state: 'on' },
      { id: 'lock', roomId: '1', name: 'Door lock', kind: 'lock', state: 'locked' },
      { id: 'alarm', roomId: '1', name: 'Alarm', kind: 'alarm', state: 'armed' },
      { id: 'garage', roomId: '1', name: 'Garage door', kind: 'garage-door', state: 'closed' },
    ];
    try {
      await assert.rejects(pressRoomThing('Study', 'Unpowered Lamp', hue), /"Unpowered Lamp" is unreachable/);
      await pressRoomThing('Study', 'Desk Lamp', hue);
      await pressRoomThing('Study', 'Floor Lamp', hue);
      const rooms = await readRoomThings({ hue, readScreens });
      assert.deepEqual(rooms, [
        { id: '1', name: 'Study', things: [
          { id: '1', kind: 'lamp', name: 'Desk Lamp', state: 'on' },
          { id: '2', kind: 'lamp', name: 'Floor Lamp', state: 'on' },
          { id: '3', kind: 'lamp', name: 'Unpowered Lamp', state: 'unreachable' },
        ] },
        { id: '2', name: 'Hall', things: [{ id: 'tv', kind: 'screen', name: 'Hall Screen', state: 'on' }] },
      ]);
      assert.deepEqual(rooms[0]?.things.map(({ name, state }) => [name, state]), [['Desk Lamp', 'on'], ['Floor Lamp', 'on'], ['Unpowered Lamp', 'unreachable']]);
      assert.deepEqual(rooms.map(({ name, things }) => [name, things.map(({ kind, name, state }) => [kind, name, state])]), [['Study', [['lamp', 'Desk Lamp', 'on'], ['lamp', 'Floor Lamp', 'on'], ['lamp', 'Unpowered Lamp', 'unreachable']]], ['Hall', [['screen', 'Hall Screen', 'on']]]]);
      ctx.recorder.event('room-devices-read', { rooms: 2 });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.message : String(error));
    }
  },
}];
