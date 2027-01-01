// ROOMS-LEDGER-P0 — `eln room` speaks to the real Rooms API (in-process) with the owner credential.
import { describe, expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { createRoomLedger } from '../rooms/room-ledger.js';
import { readRoomsPolicy } from '../rooms/room-policy.js';
import { createRoomsApi } from '../rooms/rooms-api.js';
import { formatRoomLine, registerRoomCommands } from './room-cli.js';

describe('eln room', () => {
  test('council-view reads the ledger through view@1 and emits the redacted result', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'room-council-cli-'));
    const ledger = join(dir, 'rows.jsonl');
    appendFileSync(ledger, JSON.stringify({ speaker: 'DSP', at: '2026-12-16T21:10:00Z', metrics: [{ name: 'queue', value: 7 }], prescription: 'refill', owner: 'SUP', stage: 'supply' }) + '\n');
    appendFileSync(ledger, JSON.stringify({ speaker: 'TC', at: '2026-12-16T21:11:00Z', metrics: [{ name: 'wait', value: 42, unit: 'm' }], prescription: 'review Globex Ltd using OPENROUTER_API_KEY=sk9fG3hJ2kL8mN1p', owner: 'TC', stage: 'land' }) + '\n');
    const lines: string[] = [];
    const program = new Command().exitOverride();
    registerRoomCommands(program, { out: line => lines.push(line) });
    await program.parseAsync(['node', 'eln', 'room', 'council-view', ledger, '--red-cells', 'land', '--customers', 'Globex Ltd', '--json']);
    const view = JSON.parse(lines[0]!) as { contract: string; turns: Array<{ point: string | null; bubble: string }>; minutes: string[] };
    expect(view.contract).toBe('view@1');
    expect(view.turns.map(t => t.point)).toEqual([null, 'land']);
    expect(view.turns.map(t => t.bubble)).toEqual(view.minutes);
    expect(JSON.stringify(view)).not.toContain('Globex');
    expect(JSON.stringify(view)).not.toContain('sk9fG3hJ2kL8mN1p');
  });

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
