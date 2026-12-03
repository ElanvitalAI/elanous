// ROOMS-LEDGER-P0 — `eln room` speaks to the real Rooms API (in-process) with the owner credential.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { createRoomLedger } from '../rooms/room-ledger.js';
import { readRoomsPolicy } from '../rooms/room-policy.js';
import { createRoomsApi } from '../rooms/rooms-api.js';
import { formatRoomLine, registerRoomCommands } from './room-cli.js';

describe('eln room', () => {
  test('create → invite → post with @codex → members, against the Rooms API', async () => {
    const policy = readRoomsPolicy();
    const ledger = createRoomLedger({ dir: mkdtempSync(join(tmpdir(), 'room-cli-')), policy });
    const api = createRoomsApi({ ledger, policy, authenticate: (req) => (req.headers.get('authorization') === 'Bearer t0k'
      ? { principal: { kind: 'human', address: 'human:owner', name: 'Owner', spaces: ['personal:owner'] }, operator: true } : null) });
    const lines: string[] = [];
    const errors: string[] = [];
    const run = async (...argv: string[]): Promise<void> => {
      const program = new Command().exitOverride();
      registerRoomCommands(program, {
        baseUrl: () => 'http://nexus', token: () => 't0k', out: (l) => lines.push(l), err: (l) => errors.push(l), setExitCode: () => undefined,
        fetch: (async (input: string | URL | Request, init?: RequestInit) => (await api.handle(new Request(String(input), init)))!) as typeof fetch,
      });
      await program.parseAsync(['node', 'eln', 'room', ...argv]);
    };
    await run('create', 'Launch', 'plan');
    const id = lines[0]!.split(' ')[0]!;
    expect(lines[0]).toBe(`${id}  Launch plan  [personal:owner]`);
    await run('invite', id, 'codex');
    expect(lines.at(-1)).toBe('agents: agent:codex');
    await run('post', id, '@codex', 'status?');
    expect(lines.at(-1)).toMatch(/^posted #2 rmsg-2-[0-9a-f]{6} → waking agent:codex$/);
    await run('post', id, 'answer', '--as', 'agent:codex');
    await run('members', id);
    expect(lines.slice(-3)).toEqual(['Launch plan', '  person  Owner  (human:owner)', '  agent   agent:codex']);
    await run('post', id, 'nope', '--as', 'agent:claude');
    expect(errors.at(-1)).toBe(`room: no room ${id} you can see`);
  });
  test('a tail line names the sender and marks thread replies', () => {
    expect(formatRoomLine({ seq: 3, at: Date.UTC(2026, 11, 3, 14, 5), from: 'agent:codex', kind: 'answer', body: 'green', id: 'x', thread: 'y' })).toBe('#3 14:05 agent:codex ↳: green');
    expect(formatRoomLine({ seq: 1, at: Date.UTC(2026, 11, 3, 14, 5), from: 'server', kind: 'system', body: 'invited', id: 'x' })).toBe('#1 14:05 ·: invited');
  });
});
