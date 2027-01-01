import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';
import { createRoomLedger } from '../rooms/room-ledger.js';
import { createRoomRouter } from '../rooms/room-mention-route.js';
import { readRoomsPolicy } from '../rooms/room-policy.js';

for (const seed of [1, 2, 3]) test(`room debate scene seed ${seed}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'room-debate-'));
  try {
    const result = await runSimWorlds({ worldId: 'rooms', seed, engine: 'both', only: 'SIX-WAYS-BOTS-IN-A-ROOM-TAKE-SIDES', stateRoot: root, runId: `debate-${seed}`, expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason])).toEqual([['legacy', 'pass', null], ['graph', 'pass', null]]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 240_000);

test('a debate also delivers the request to an invited ordinary agent', async () => {
  const root = mkdtempSync(join(tmpdir(), 'room-debate-mixed-'));
  const policy = readRoomsPolicy();
  const ledger = createRoomLedger({ dir: root, policy });
  const person = { kind: 'human' as const, address: 'human:alice' as const, spaces: ['org:acme' as const] };
  const bots: string[] = [];
  const agents: string[] = [];
  const router = createRoomRouter({ ledger, policy,
    personaResponder: async input => { bots.push(input.agent); return 'Bot answer'; },
    cliResponder: () => async input => { agents.push(input.agent); return 'Agent answer'; },
  });
  try {
    const room = ledger.createRoom(person, { space: 'org:acme', title: 'Price' });
    if (!room.ok) throw new Error(room.message);
    for (const address of ['bot:alpha', 'bot:beta', 'agent:codex']) expect(ledger.invite(person, room.value.id, address).ok).toBe(true);
    const posted = ledger.post(person, room.value.id, { body: '@bot:alpha @bot:beta @agent:codex debate the pros and cons' });
    expect(posted.ok).toBe(true);
    await router.idle();
    expect(bots).toEqual(['bot:alpha', 'bot:beta', 'bot:alpha', 'bot:beta', 'bot:alpha']);
    expect(agents).toEqual(['agent:codex']);
    const page = ledger.read(person, room.value.id);
    if (!page.ok) throw new Error(page.message);
    expect(page.value.messages.filter(m => m.from === 'agent:codex').map(m => m.body)).toEqual(['Agent answer']);
  } finally { router.dispose(); rmSync(root, { recursive: true, force: true }); }
});
