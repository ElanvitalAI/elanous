import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { noteCase } from '../kit/case-ledger/index.js';
import { loadIncidentPolicy, raise } from '../kit/incident/index.js';

test('real JSONL REPL sends the current owned signal in its model request', async () => {
  const root = mkdtempSync(join(tmpdir(), 'seat-receptor-entry-'));
  const seat = join(root, 'seats', 'OP'), state = join(root, 'state'), home = join(root, 'home');
  mkdirSync(seat, { recursive: true }); mkdirSync(home, { recursive: true });
  try {
    const { policy } = loadIncidentPolicy();
    if (!policy) throw new Error('Missing incident policy');
    const now = new Date();
    const raised = raise({ stateRoot: state, policy, domain: 'elan-signals' }, { key: 'entry-signal', by: 'DSP', owner: 'OP', coordinator: 'OP', detail: 'entry-evidence' }, now);
    expect(raised.outcome).toBe('opened');
    const noted = noteCase(state, 'elan-signals', 'entry-signal', { by: 'DSP', why: 'fixture', meta: { signal: { kind: 'health.stall', elan: 'DSP', subscribers: [], held: false } } }, now);
    expect(noted?.meta.signal).toEqual({ kind: 'health.stall', elan: 'DSP', subscribers: [], held: false });
    expect(raised.incident?.owner).toBe('OP');
    const bin = join(root, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'gh'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const env: Record<string, string | undefined> = { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH ?? ''}`, HOME: home, ELANOUS_STATE_DIR: state, ELANOUS_CONFIG_DIR: state, ELANOUS_NEXT_TUI_STREAM: '0', ELANOUS_NEXT_TUI_BG_STATUS: '0' };
    delete env.ELANOUS_TRACK; delete env.COORD_ID; delete env.ELANOUS_SEAT;
    const proc = Bun.spawn(['bun', join(import.meta.dir, 'seat-turn-context-entry.driver.ts')], { cwd: seat, env, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
    await proc.stdin.write(JSON.stringify({ id: 't1', prompt: 'receptor entry question' }) + '\n');
    await proc.stdin.end();
    const [exit, out, err] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    expect(exit).toBe(0);
    expect(out).toContain('"turnId":"t1"');
    const capture = err.split('\n').find(line => line.startsWith('RECEPTOR_CAPTURE '));
    expect(capture).toContain('entry-signal [OP] entry-evidence');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
