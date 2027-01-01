// ROOM-THINGS-ONE-LIST-REST-C1 — Things of a room are listed with their state and one press sets a thing or a scene and reads it back
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerHomeCommands } from '../../../cli/home-cli.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { saveHueCredential } from '../../../home/hue-key.js';
import { listRoomThings, pressRoomThing } from '../../../home/room-things.js';
import { currentBackendId, useBackend } from '../../../nexus/config/secrets.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ROOM-THINGS-ONE-LIST-REST-C1',
    title: 'Things of a room are listed with their state and one press sets a thing or a scene and reads it back',
    async run(ctx) {
      const previousSource = getElanousConfigDirOverrideSource();
      const previousConfig = previousSource ? getElanousConfigDir() : undefined;
      const previousBackend = currentBackendId();
      const root = join(ctx.universeRoot, 'room-things');
      const key = 'sim-hue-key-49201';
      const bridgeId = '001788fffe123456';
      const requests: string[] = [];
      const output: string[] = [];

      const lights: Record<string, { name: string; state: { on: boolean; reachable: boolean } }> = {
        '1': { name: 'Desk Lamp', state: { on: false, reachable: true } },
        '2': { name: 'Window Lamp', state: { on: true, reachable: true } },
        '3': { name: 'Porch Bulb', state: { on: false, reachable: false } },
      };
      const groups: Record<string, { name: string; type: string; lights: string[]; sensors?: string[]; action?: { scene?: string } }> = {
        '1': { name: 'Living Room', type: 'Room', lights: ['1', '4', '2', '3'], sensors: ['s1'], action: {} },
        '2': { name: 'Storage', type: 'Room', lights: [], action: {} },
      };
      const sensors: Record<string, { name: string; type: string; config: { reachable: boolean } }> = {
        s1: { name: 'Wall Switch', type: 'ZLLSwitch', config: { reachable: true } },
      };
      const scenes: Record<string, { name: string; group: string }> = {
        sc1: { name: 'Evening', group: '1' },
      };

      let activeBridgeId = bridgeId;
      let failReads = false;
      let readDelayMs = 0;

      const fakeFetch = async (url: string, init?: RequestInit): Promise<Response> => {
        const parsed = new URL(url);
        const method = init?.method ?? 'GET';
        assert.equal(parsed.hostname, '192.168.1.2', 'only the local bridge is contacted');
        requests.push(`${method} ${parsed.pathname.replace(key, '<key>')}`);
        if (method === 'GET' && readDelayMs > 0) await Bun.sleep(readDelayMs);
        if (failReads && method === 'GET') return new Response('bridge down', { status: 503 });
        if (parsed.pathname === `/api/${key}` && method === 'GET') {
          return Response.json({ config: { bridgeid: activeBridgeId }, lights, groups, sensors, scenes });
        }
        const lightMatch = /^\/api\/[^/]+\/lights\/([^/]+)\/state$/.exec(parsed.pathname);
        if (lightMatch && method === 'PUT') {
          const id = lightMatch[1]!;
          const body = JSON.parse(String(init?.body ?? '{}')) as { on?: boolean };
          if (lights[id] && typeof body.on === 'boolean') {
            lights[id]!.state.on = body.on;
            return Response.json([{ success: { [`/lights/${id}/state/on`]: body.on } }]);
          }
          return Response.json([{ error: { type: 3, description: 'not found' } }]);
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
          return Response.json([{ error: { type: 3, description: 'not found' } }]);
        }
        throw new Error(`Unexpected bridge request: ${method} ${parsed.pathname}`);
      };

      try {
        setElanousConfigDir(root);
        useBackend('file');
        await saveHueCredential({ bridgeId, address: '192.168.1.2', key });

        const program = new Command();
        registerHomeCommands(program, async () => ['192.168.1.2'], { fetch: fakeFetch, print: (line) => output.push(line) });

        // C1.1: Things of a room are listed with their current state (including an unreachable thing without blocking others).
        await program.parseAsync(['node', 'eln', 'home', 'rooms']);
        assert.deepEqual(output, [
          'Room: Living Room',
          '  Lamp: Desk Lamp [off]',
          '  Lamp: 4 [unreachable]',
          '  Lamp: Window Lamp [on]',
          '  Lamp: Porch Bulb [unreachable]',
          '  Button: Wall Switch [ready]',
          '  Scene: Evening [ready]',
          'Room: Storage',
        ], 'expected unified room list with states');

        // C1.2: One press sets a thing and reads back the resulting state to update the list.
        output.length = 0;
        await program.parseAsync(['node', 'eln', 'home', 'press', 'Living Room', 'Desk Lamp']);
        assert.deepEqual(output, [
          'Room: Living Room',
          '  Lamp: Desk Lamp [on]',
          '  Lamp: 4 [unreachable]',
          '  Lamp: Window Lamp [on]',
          '  Lamp: Porch Bulb [unreachable]',
          '  Button: Wall Switch [ready]',
          '  Scene: Evening [ready]',
          'Room: Storage',
        ], 'expected updated list after pressing a thing');

        // C1.3: One press activates a scene and reads back the resulting states to update the list.
        output.length = 0;
        await program.parseAsync(['node', 'eln', 'home', 'press', 'Living Room', 'Evening']);
        assert.deepEqual(output, [
          'Room: Living Room',
          '  Lamp: Desk Lamp [on]',
          '  Lamp: 4 [unreachable]',
          '  Lamp: Window Lamp [off]',
          '  Lamp: Porch Bulb [unreachable]',
          '  Button: Wall Switch [ready]',
          '  Scene: Evening [active]',
          'Room: Storage',
        ], 'expected updated list after activating a scene');

        // Race: two concurrent presses serialize so neither toggle is lost.
        readDelayMs = 15;
        const [first, second] = await Promise.all([
          pressRoomThing('Living Room', 'Desk Lamp', { fetch: fakeFetch }),
          pressRoomThing('Living Room', 'Desk Lamp', { fetch: fakeFetch }),
        ]);
        readDelayMs = 0;
        assert.equal(first[0]?.things.find((t) => t.name === 'Desk Lamp')?.state, 'off', 'first concurrent press toggles off');
        assert.equal(second[0]?.things.find((t) => t.name === 'Desk Lamp')?.state, 'on', 'second concurrent press toggles back on');

        // Stale/wrong bridge identity is rejected.
        activeBridgeId = '001788fffeabcdef';
        await assert.rejects(listRoomThings({ fetch: fakeFetch }), /does not match the paired bridge/);
        activeBridgeId = bridgeId;

        // Unread: failed bridge read throws instead of returning an empty list.
        failReads = true;
        await assert.rejects(listRoomThings({ fetch: fakeFetch }), /Could not read the local Hue bridge/);
        failReads = false;

        assert.deepEqual(requests, [
          'GET /api/<key>',
          'GET /api/<key>', 'PUT /api/<key>/lights/1/state', 'GET /api/<key>',
          'GET /api/<key>', 'PUT /api/<key>/groups/1/action', 'GET /api/<key>',
          'GET /api/<key>', 'PUT /api/<key>/lights/1/state', 'GET /api/<key>',
          'GET /api/<key>', 'PUT /api/<key>/lights/1/state', 'GET /api/<key>',
          'GET /api/<key>',
          'GET /api/<key>',
        ]);
        ctx.recorder.event('room-things-verified', { requests: requests.length });
        return { ok: true };
      } catch (error) {
        return simWorldFailure(error instanceof Error ? error.message : String(error));
      } finally {
        useBackend(previousBackend);
        if (previousConfig && previousSource) setElanousConfigDir(previousConfig, previousSource);
        else resetElanousConfigDir();
      }
    },
  },
];
