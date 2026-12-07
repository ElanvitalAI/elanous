import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getRecordingStore } from '../capture/recording-store.js';
import { recordPtyOutputRuntime, stopPtyRecordingRuntime } from '../tool-runtime/pty-recording-runtimes.js';
import { requestEls } from './public-client.js';
import type { ElsPty } from './core.js';
import { elsSocketPath, startElsServer } from './server.js';
import { AUTH_OWNER_TOKEN_ENV } from './server-auth.js';
import { scanImports } from './boundary-scan.js';

test('recording crosses the real client socket and remains compatible with the recording runtime', async () => {
  const root = mkdtempSync(join(tmpdir().length > 40 ? '/tmp' : tmpdir(), 'elanous-simsock-rec-'));
  const previousOwner = process.env[AUTH_OWNER_TOKEN_ENV];
  const previousPane = process.env.ELANOUS_ELS_PANE_TOKEN;
  delete process.env.ELANOUS_ELS_PANE_TOKEN;
  let output: ((data: string) => void) | undefined;
  const pty: ElsPty = {
    id: 'pty-recording-contract', isAlive: () => true, write: () => {},
    renderScreen: async () => '', onExit: () => {}, kill: () => {},
    onOutput: (cb) => { output = cb; return { dispose: () => { output = undefined; } }; },
  };
  let close: (() => Promise<void>) | undefined;
  try {
    const server = await startElsServer({ stateRoot: root, spawn: () => pty });
    if ('exitCode' in server) throw new Error(server.message);
    close = server.close;
    const socket = elsSocketPath(root);
    const owner = process.env[AUTH_OWNER_TOKEN_ENV];
    expect(owner).toBeDefined();
    const ask = (request: Parameters<typeof requestEls>[1]) => requestEls(socket, request, 10_000, owner);
    const seat = await ask({ op: 'seat-set', seat: 'OP' });
    if (seat.exitCode !== 0) throw new Error(`seat-set: ${seat.message}`);
    const made = await ask({ op: 'new', ws: 'REC', cwd: '/tmp', command: ['sh'] });
    expect(made.exitCode).toBe(0);
    const pane = (JSON.parse(made.message) as { pane: string }).pane;
    const start = await ask({ op: 'record', pane });
    expect(start.exitCode).toBe(0);
    expect(start.transport).toEqual({ outcome: 'answered' });
    const id = (JSON.parse(start.message) as { recordingId: string }).recordingId;
    expect(getRecordingStore().get(id)?.source).toEqual({ paneId: pane });
    output?.('boundary-contract-frame\r\n');
    const stopped = JSON.parse((await stopPtyRecordingRuntime.run({ recordingId: id }, { surface: 'skill' })).output) as { status: string; encoder: string; frameCount: number; asciicast: string };
    expect(stopped.status).toBe('stopped');
    expect(stopped.encoder).toBe('asciicast');
    expect(stopped.frameCount).toBe(1);
    expect(stopped.asciicast).toContain('boundary-contract-frame');
    const result = await ask({ op: 'record', pane });
    expect(result.exitCode).toBe(0);
    expect(result.transport).toEqual({ outcome: 'answered' });
    const saved = JSON.parse(result.message) as { recordingId: string; path: string };
    expect(saved.recordingId).toBe(id);
    expect(readFileSync(saved.path, 'utf8')).toContain('boundary-contract-frame');
    expect(getRecordingStore().get(id)).toBeNull();
    const runtimeStart = JSON.parse((await recordPtyOutputRuntime.run({ source: { paneId: 'runtime-pane' }, cols: 90, rows: 31, title: 'runtime contract' }, { surface: 'skill' })).output) as { recordingId: string; encoder: string; source: { paneId: string } };
    expect(runtimeStart.encoder).toBe('asciicast');
    expect(runtimeStart.source).toEqual({ paneId: 'runtime-pane' });
    const runtimeEntry = getRecordingStore().get(runtimeStart.recordingId);
    expect(runtimeEntry).not.toBeNull();
    runtimeEntry!.handle.write('runtime-frame', 'o');
    const runtimeStop = JSON.parse((await stopPtyRecordingRuntime.run({ recordingId: runtimeStart.recordingId }, { surface: 'skill' })).output) as { status: string; frameCount: number; asciicast: string };
    expect(runtimeStop.status).toBe('stopped');
    expect(runtimeStop.frameCount).toBe(1);
    expect(runtimeStop.asciicast).toContain('runtime-frame');
    expect(JSON.parse(runtimeStop.asciicast.split('\n')[0]!)).toMatchObject({ version: 2, width: 90, height: 31, title: 'runtime contract' });
    getRecordingStore().forget(runtimeStart.recordingId);
    const missing = JSON.parse((await stopPtyRecordingRuntime.run({ recordingId: 'missing-recording' }, { surface: 'skill' })).output);
    expect(missing).toEqual({ recordingId: 'missing-recording', encoder: 'asciicast', status: 'not-found', durationSec: 0, frameCount: 0, note: 'Unknown recordingId. Either it was never started or already evicted.' });
    console.log('RECORDING_CONTRACT ' + JSON.stringify({ start: start.exitCode, startTransport: start.transport?.outcome, runtimeStatus: stopped.status, encoder: stopped.encoder, frameCount: stopped.frameCount, framePresent: stopped.asciicast.includes('boundary-contract-frame'), stop: result.exitCode, stopTransport: result.transport?.outcome, sameId: saved.recordingId === id, savedFrame: readFileSync(saved.path, 'utf8').includes('boundary-contract-frame'), forgotten: getRecordingStore().get(id) === null }));
    for (const [file, forbidden] of [['public-client.ts', 'tool-runtime'], ['client.ts', 'tool-runtime'], ['server.ts', 'tool-runtime']] as const) {
      expect(scanImports(readFileSync(join(import.meta.dir, file), 'utf8')).filter((entry) => !entry.typeOnly && entry.spec.includes(forbidden))).toEqual([]);
    }
    expect(scanImports(readFileSync(join(import.meta.dir, '../tool-runtime/pty-recording-runtimes.ts'), 'utf8')).filter((entry) => entry.spec.includes('/els/'))).toEqual([]);
  } finally {
    await close?.();
    if (previousOwner === undefined) delete process.env[AUTH_OWNER_TOKEN_ENV]; else process.env[AUTH_OWNER_TOKEN_ENV] = previousOwner;
    if (previousPane === undefined) delete process.env.ELANOUS_ELS_PANE_TOKEN; else process.env.ELANOUS_ELS_PANE_TOKEN = previousPane;
    rmSync(root, { recursive: true, force: true });
  }
});
