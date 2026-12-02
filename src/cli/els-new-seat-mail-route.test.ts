import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElsCore, type ElsPty } from '../els/core.js';
import { emptyJournal } from '../els/space.js';
import { resolveWake, wakeRecipient } from '../loops/msg-wake.js';
import { createdSeatFromNewAnswer, syncSeatRegistry } from './els-cli.js';
import { inferLivePaneKind, parseLiveElsList } from './seat-cli.js';

const tempDirs: string[] = [];
afterEach(() => { for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function simPty(id: string, pid: number) {
  const writes: string[] = [];
  const pty: ElsPty = {
    id,
    pid,
    processBinding: { pid, generation: `gen-${pid}`, start: '2026-12-01T00:00:00Z' },
    isAlive: () => true,
    write: (text) => { writes.push(text); },
    writeAll: async (text) => { writes.push(text); },
    bracketedPasteEnabled: () => true,
    renderScreen: async () => `${id} › `,
    onExit: () => {},
    kill: () => {},
  };
  return { pty, writes };
}

test('els new answer exposes only a valid explicit server seat identity', () => {
  expect(createdSeatFromNewAnswer('{"pane":"p1","seat":"ux"}')).toBe('UX');
  expect(createdSeatFromNewAnswer('{"pane":"p1"}')).toBeUndefined();
  expect(createdSeatFromNewAnswer('not json')).toBeUndefined();
});

test('live els parser recognizes agent foreground before the first status probe and keeps workspace data', () => {
  expect(inferLivePaneKind({ kind: 'shell', command: ['/opt/bin/eln'] })).toBe('eln');
  expect(inferLivePaneKind({ kind: 'shell', command: ['zsh', '-lc', 'export ELANOUS_TRACK=UX; exec claude'] })).toBe('claude');
  expect(inferLivePaneKind({ kind: 'shell', command: ['zsh'] })).toBe('shell');
  expect(parseLiveElsList(JSON.stringify({
    panes: [
      { seat: 'UX', address: 'local:HQ/t1/p1', state: 'working', ptyId: 'pty1', kind: 'shell', command: ['eln'] },
      { seat: 'REVIEW-1', address: 'local:HQ/t2/p2', state: 'idle', ptyId: 'pty2', kind: 'shell', command: ['zsh'] },
      { seat: 'OLD', address: 'local:HQ/t3/p3', state: 'exited', ptyId: 'pty3', kind: 'eln', command: ['eln'] },
    ],
    workspaces: [{ id: 'w1', name: 'HQ', coordinatorSeat: 'OP' }],
  }))).toEqual({
    panes: [
      { seat: 'UX', address: 'local:HQ/t1/p1', kind: 'eln' },
      { seat: 'REVIEW-1', address: 'local:HQ/t2/p2', kind: 'shell' },
    ],
    workspaces: [{ id: 'w1', name: 'HQ', coordinatorSeat: 'OP' }],
  });
  expect(parseLiveElsList('{broken')).toBeNull();
});

test('sim world: els new synthetic seat binds server identity, registers pane, delivers mail wake, and keeps existing seat intact', async () => {
  const root = mkdtempSync(join(tmpdir(), 'els-new-seat-mail-route-'));
  tempDirs.push(root);
  const seatStateRoot = join(root, 'seat-state');
  const stateRoot = join(root, 'state');

  let stored = emptyJournal();
  let nextPid = 41000;
  const spawnedEnvs = new Map<string, Readonly<Record<string, string>>>();
  const ptys = new Map<string, ReturnType<typeof simPty>>();
  const core = createElsCore({
    load: () => stored,
    save: (next) => { stored = next; },
    spawn: (_command, cwd, _title, env) => {
      const pid = nextPid++;
      const sim = simPty(`pty_${pid}`, pid);
      spawnedEnvs.set(cwd, env);
      ptys.set(sim.pty.id, sim);
      return sim.pty;
    },
  });
  expect(core.start()).toBeUndefined();

  // Existing seat already registered and bound
  const existingNew = core.newPane({ ws: 'HQ', cwd: '/sim/seats/OP-EXISTING', command: ['eln'], title: 'OP-EXISTING', seatIdentity: 'OP-EXISTING' });
  expect(existingNew.exitCode).toBe(0);
  const existingList = parseLiveElsList(core.list().message);
  expect(existingList?.panes.map((p) => p.seat)).toEqual(['OP-EXISTING']);
  const initSync = await syncSeatRegistry(new Set(['OP-EXISTING']), {
    seatStateRoot,
    readLivePanes: async () => existingList!.panes,
    stderr: () => {},
  });
  expect(initSync.ok).toBe(true);
  expect(initSync.written).toBe(true);

  // Synthetic new seat opened via `els new` without pre-existing registry row or explicit seatIdentity
  const created = core.newPane({ ws: 'HQ', cwd: '/sim/seats/SYNTH-REVIEW-2', command: ['eln'], title: 'SYNTH-REVIEW-2' });
  expect(created.exitCode).toBe(0);
  const createdSeat = createdSeatFromNewAnswer(created.message);
  expect(createdSeat).toBe('SYNTH-REVIEW-2');
  expect(spawnedEnvs.get('/sim/seats/SYNTH-REVIEW-2')?.ELANOUS_TRACK).toBe('SYNTH-REVIEW-2');
  expect(core.seatBindings().map((row) => row.seat).sort()).toEqual(['OP-EXISTING', 'SYNTH-REVIEW-2']);

  const listedAfter = parseLiveElsList(core.list().message);
  expect(listedAfter?.panes.map((p) => ({ seat: p.seat, kind: p.kind }))).toEqual([
    { seat: 'OP-EXISTING', kind: 'eln' },
    { seat: 'SYNTH-REVIEW-2', kind: 'eln' },
  ]);

  const stderrLines: string[] = [];
  const synced = await syncSeatRegistry(new Set([createdSeat!]), {
    seatStateRoot,
    readLivePanes: async () => listedAfter!.panes,
    stderr: (line) => stderrLines.push(line),
  });
  expect(synced.ok).toBe(true);
  expect(synced.written).toBe(true);

  const registryJson = JSON.parse(readFileSync(join(seatStateRoot, 'seat-registry.json'), 'utf8')) as {
    seats: Array<{ address: string; wake: string; optIn?: boolean; runtime?: string; target?: string }>;
  };
  const synthRow = registryJson.seats.find((row) => row.address === 'SYNTH-REVIEW-2');
  const existingRow = registryJson.seats.find((row) => row.address === 'OP-EXISTING');
  const createdAddress = (JSON.parse(created.message) as { address: string }).address;
  expect(synthRow).toMatchObject({ address: 'SYNTH-REVIEW-2', wake: 'els', optIn: true, runtime: 'eln', target: `els:${createdAddress}` });
  expect(existingRow).toMatchObject({ address: 'OP-EXISTING', wake: 'els', optIn: true, runtime: 'eln' });

  // Mail wake route resolution & delivery for both new synthetic seat and existing seat
  const synthRoute = resolveWake('SYNTH-REVIEW-2', { seatStateRoot });
  expect(synthRoute).toMatchObject({ wake: 'els', source: 'seat-registry', optIn: true, runtime: 'eln' });

  const wakeNew = await wakeRecipient('SYNTH-REVIEW-2', 101, { from: 'OP' }, { seatStateRoot, stateRoot, live: true });
  expect(wakeNew).toMatchObject({ wake: 'els', source: 'seat-registry', runtime: 'eln', result: 'eln-mail-watch' });

  const wakeExisting = await wakeRecipient('OP-EXISTING', 102, { from: 'UX' }, { seatStateRoot, stateRoot, live: true });
  expect(wakeExisting).toMatchObject({ wake: 'els', source: 'seat-registry', runtime: 'eln', result: 'eln-mail-watch' });
});

test('opened seat registry sync fails closed when the server seat binding is absent or unreadable', async () => {
  const errors: string[] = [];
  const unavailable = await syncSeatRegistry(new Set(['UX']), {
    readLivePanes: async () => null,
    stderr: (line) => errors.push(line),
  });
  expect(unavailable).toMatchObject({ ok: false, written: false, stage: 'server-seat-read' });
  expect(unavailable.reason).toContain('UX');
  expect(errors.join('')).toContain('seat registry not synced');

  const missingErrors: string[] = [];
  const missingSeat = await syncSeatRegistry(new Set(['SYNTH-MISSING']), {
    readLivePanes: async () => [{ seat: 'OP-EXISTING', address: 'HQ/t1/p1', kind: 'eln' }],
    stderr: (line) => missingErrors.push(line),
  });
  expect(missingSeat).toMatchObject({ ok: false, written: false, stage: 'server-seat-read' });
  expect(missingSeat.reason).toContain('SYNTH-MISSING');
  expect(missingErrors.join('')).toContain('server seat identity missing for SYNTH-MISSING');
});

test('opened seat registry sync reports rejected registry writes instead of claiming success', async () => {
  const errors: string[] = [];
  const result = await syncSeatRegistry(new Set(['UX']), {
    readLivePanes: async () => [{ seat: 'UX', address: 'HQ/t1/p1', kind: 'eln' }],
    writeRegistry: () => { throw new Error('registry is read-only'); },
    stderr: (line) => errors.push(line),
  });
  expect(result).toMatchObject({ ok: false, written: false, stage: 'registry-write', reason: 'registry is read-only' });
  expect(errors.join('')).toContain('registry is read-only');
});
