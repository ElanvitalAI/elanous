import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerHomeCommands } from '../cli/home-cli.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { useBackend, currentBackendId } from '../nexus/config/secrets.js';
import { saveHueCredential } from './hue-key.js';
import { listRoomThings, pressRoomThing } from './room-things.js';

const KEY = 'test-hue-key-12345';
const BRIDGE_ID = '001788fffe123456';

function createFakeBridge() {
  const lights: Record<string, { name: string; state: { on: boolean; reachable: boolean } }> = {
    '1': { name: 'Desk Lamp', state: { on: false, reachable: true } },
    '2': { name: 'Floor Lamp', state: { on: true, reachable: true } },
    '3': { name: 'Hallway Bulb', state: { on: false, reachable: false } },
  };
  const groups: Record<string, { name: string; type: string; lights: string[]; sensors?: string[]; action?: { scene?: string } }> = {
    '10': { name: 'Study', type: 'Room', lights: ['1', '2', '3'], sensors: ['s1'], action: {} },
    '11': { name: 'Empty Loft', type: 'Room', lights: [], action: {} },
  };
  const sensors: Record<string, { name: string; type: string; config: { reachable: boolean } }> = {
    s1: { name: 'Wall Switch', type: 'ZLLSwitch', config: { reachable: true } },
  };
  const scenes: Record<string, { name: string; group: string }> = {
    sc1: { name: 'Focus', group: '10' },
  };
  const requests: string[] = [];
  let bridgeId = BRIDGE_ID;
  let failReads = false;

  const fetch = async (url: string, init?: RequestInit): Promise<Response> => {
    const parsed = new URL(url);
    const method = init?.method ?? 'GET';
    requests.push(`${method} ${parsed.pathname.replace(KEY, '<key>')}`);
    if (failReads && method === 'GET') return new Response('unavailable', { status: 503 });
    if (parsed.pathname === `/api/${KEY}` && method === 'GET') {
      return Response.json({ config: { bridgeid: bridgeId }, lights, groups, sensors, scenes });
    }
    const lightMatch = /^\/api\/[^/]+\/lights\/([^/]+)\/state$/.exec(parsed.pathname);
    if (lightMatch && method === 'PUT') {
      const id = lightMatch[1]!;
      const body = JSON.parse(String(init?.body ?? '{}')) as { on?: boolean };
      if (lights[id] && typeof body.on === 'boolean') {
        lights[id]!.state.on = body.on;
        return Response.json([{ success: { [`/lights/${id}/state/on`]: body.on } }]);
      }
      return Response.json([{ error: { type: 3, description: 'resource not available' } }]);
    }
    const groupMatch = /^\/api\/[^/]+\/groups\/([^/]+)\/action$/.exec(parsed.pathname);
    if (groupMatch && method === 'PUT') {
      const id = groupMatch[1]!;
      const body = JSON.parse(String(init?.body ?? '{}')) as { scene?: string };
      if (groups[id] && body.scene && scenes[body.scene]?.group === id) {
        groups[id]!.action = { scene: body.scene };
        lights['1']!.state.on = true;
        lights['2']!.state.on = false;
        return Response.json([{ success: { [`/groups/${id}/action/scene`]: body.scene } }]);
      }
      return Response.json([{ error: { type: 3, description: 'scene not available' } }]);
    }
    return new Response('not found', { status: 404 });
  };

  return {
    fetch,
    requests,
    setBridgeId: (next: string) => { bridgeId = next; },
    setFailReads: (next: boolean) => { failReads = next; },
  };
}

test('lists each room things with states, presses a thing and a scene, and reads back the updated list', async () => {
  const root = mkdtempSync(join(tmpdir(), 'room-things-'));
  const prevBackend = currentBackendId();
  setElanousConfigDir(root);
  useBackend('file');
  try {
    await saveHueCredential({ bridgeId: BRIDGE_ID, address: '192.168.1.2', key: KEY });
    const bridge = createFakeBridge();
    const output: string[] = [];
    const program = new Command();
    registerHomeCommands(program, async () => ['192.168.1.2'], { fetch: bridge.fetch, print: (line) => output.push(line) });

    await program.parseAsync(['node', 'eln', 'home', 'rooms']);
    expect(output).toEqual([
      'Room: Study',
      '  Lamp: Desk Lamp [off]',
      '  Lamp: Floor Lamp [on]',
      '  Lamp: Hallway Bulb [unreachable]',
      '  Button: Wall Switch [ready]',
      '  Scene: Focus [ready]',
      'Room: Empty Loft',
    ]);

    output.length = 0;
    await program.parseAsync(['node', 'eln', 'home', 'press', 'Study', 'Desk Lamp']);
    expect(output).toEqual([
      'Room: Study',
      '  Lamp: Desk Lamp [on]',
      '  Lamp: Floor Lamp [on]',
      '  Lamp: Hallway Bulb [unreachable]',
      '  Button: Wall Switch [ready]',
      '  Scene: Focus [ready]',
      'Room: Empty Loft',
    ]);

    output.length = 0;
    await program.parseAsync(['node', 'eln', 'home', 'press', 'Study', 'Focus']);
    expect(output).toEqual([
      'Room: Study',
      '  Lamp: Desk Lamp [on]',
      '  Lamp: Floor Lamp [off]',
      '  Lamp: Hallway Bulb [unreachable]',
      '  Button: Wall Switch [ready]',
      '  Scene: Focus [active]',
      'Room: Empty Loft',
    ]);

    await expect(pressRoomThing('Study', 'Hallway Bulb', { fetch: bridge.fetch })).rejects.toThrow('"Hallway Bulb" is unreachable.');

    bridge.setBridgeId('001788fffe999999');
    await expect(listRoomThings({ fetch: bridge.fetch })).rejects.toThrow('does not match the paired bridge');
    bridge.setBridgeId(BRIDGE_ID);

    bridge.setFailReads(true);
    await expect(listRoomThings({ fetch: bridge.fetch })).rejects.toThrow('Could not read the local Hue bridge.');
  } finally {
    useBackend(prevBackend);
    resetElanousConfigDir();
    rmSync(root, { recursive: true, force: true });
  }
});

test('concurrent presses on the same bridge are serialized without losing a toggle', async () => {
  const root = mkdtempSync(join(tmpdir(), 'room-things-race-'));
  const prevBackend = currentBackendId();
  setElanousConfigDir(root);
  useBackend('file');
  try {
    await saveHueCredential({ bridgeId: BRIDGE_ID, address: '192.168.1.2', key: KEY });
    const bridge = createFakeBridge();
    let reads = 0;
    const delayedFetch: typeof bridge.fetch = async (url, init) => {
      if ((init?.method ?? 'GET') === 'GET') {
        reads++;
        await Bun.sleep(reads === 1 ? 25 : 5);
      }
      return await bridge.fetch(url, init);
    };
    const [first, second] = await Promise.all([
      pressRoomThing('Study', 'Desk Lamp', { fetch: delayedFetch }),
      pressRoomThing('Study', 'Desk Lamp', { fetch: delayedFetch }),
    ]);
    expect(first[0]?.things.find((t) => t.name === 'Desk Lamp')?.state).toBe('on');
    expect(second[0]?.things.find((t) => t.name === 'Desk Lamp')?.state).toBe('off');
  } finally {
    useBackend(prevBackend);
    resetElanousConfigDir();
    rmSync(root, { recursive: true, force: true });
  }
});
