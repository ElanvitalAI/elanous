import { expect, test } from 'bun:test';
import { readRoomThings } from './room-things-readers.js';

const credential = { address: '192.168.1.2', bridgeId: '001788fffe123456', key: 'sim-hue-key-12345' };
const bridge = async () => Response.json({
  config: { bridgeid: '001788fffe123456' },
  groups: { '1': { name: 'Study', type: 'Room', lights: ['1'], sensors: ['s'] }, '2': { name: 'Hall', type: 'Room', lights: [] } },
  lights: { '1': { name: 'Lamp', state: { on: true, reachable: true } } },
  sensors: { s: { name: 'Lock', type: 'lock', config: { reachable: true } } },
});

test('lists only lamps and screens with their current states in their rooms', async () => {
  let state = 'on';
  const options = { hue: { credential, fetch: bridge }, readScreens: async () => [
    { id: 'tv', roomId: '2', name: 'Screen', kind: 'screen', state },
    { id: 'lock', roomId: '1', name: 'Lock', kind: 'lock', state: 'locked' },
    { id: 'alarm', roomId: '1', name: 'Alarm', kind: 'alarm', state: 'armed' },
    { id: 'door', roomId: '1', name: 'Garage', kind: 'garage-door', state: 'closed' },
  ] };
  expect(await readRoomThings(options)).toEqual([
    { id: '1', name: 'Study', things: [{ id: '1', kind: 'lamp', name: 'Lamp', state: 'on' }] },
    { id: '2', name: 'Hall', things: [{ id: 'tv', kind: 'screen', name: 'Screen', state: 'on' }] },
  ]);
  state = 'off';
  expect((await readRoomThings(options))[1]?.things[0]?.state).toBe('off');
});

test('does not turn a failed or malformed read into an empty result', async () => {
  await expect(readRoomThings({ hue: { credential, fetch: async () => new Response('', { status: 503 }) }, readScreens: async () => [] })).rejects.toThrow('Could not read the local Hue bridge.');
  await expect(readRoomThings({ hue: { credential, fetch: bridge }, readScreens: async () => { throw new Error('screen offline'); } })).rejects.toThrow('screen offline');
  await expect(readRoomThings({ hue: { credential, fetch: bridge }, readScreens: async () => [{ id: 's', roomId: 'missing', name: 'Screen', kind: 'screen', state: 'on' }] })).rejects.toThrow('unknown room');
  await expect(readRoomThings({ hue: { credential, fetch: bridge }, readScreens: async () => [{ id: 's', roomId: '1', name: 'Screen', kind: 'screen', state: '' }] })).rejects.toThrow('invalid');
});
