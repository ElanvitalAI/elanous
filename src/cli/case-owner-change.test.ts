import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { Command } from 'commander';
import { registerCaseResolveCommand } from './case-resolve-cli.js';
import { casePath } from '../kit/case-ledger/index.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { changeOwner, loadIncidentPolicy, raise, readIncidents, resolve, tick } from '../kit/incident/index.js';

describe('incident owner handoff', () => {
  test('CLI refuses impossible calendar dates without writing and accepts a leap day with an offset', async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'case-owner-calendar-'));
    const previousExitCode = process.exitCode;
    try {
      const policy = loadIncidentPolicy().policy!;
      const now = new Date('2026-12-22T00:00:00Z');
      const io = { stateRoot, policy };
      raise(io, { key: 'calendar', owner: 'OP', coordinator: 'OP', severity: 'P1', detail: 'repair', by: 'sensor' }, now);
      const path = casePath(stateRoot, policy.domain);
      const before = readFileSync(path, 'utf8');
      async function command(deadline: string) {
        const program = new Command();
        registerCaseResolveCommand(program, { stateRoot, now: () => now, by: 'OP' });
        await program.parseAsync(['case', 'change-owner', 'calendar', '--owner', 'TC', '--deadline', deadline, '--cause', 'handoff'], { from: 'user' });
        return process.exitCode;
      }
      for (const invalid of ['2027-02-31T00:00:00Z', '2100-02-29T00:00:00+02:00', '2028-04-31T00:00:00Z', '2027-01-01T24:00:00Z', '2027-01-01T12:60:00Z', '2027-01-01T12:00:00+24:00', '2027-01-01T12:00:00', '2026-12-22T00:00:00Z', '2026-12-21T23:59:59Z']) {
        expect(changeOwner(io, 'calendar', { owner: 'TC', deadlineAt: invalid, by: 'OP', why: 'handoff' }, now)).toBeNull();
        expect(await command(invalid)).toBe(1);
        expect(readFileSync(path, 'utf8')).toBe(before);
      }
      expect(await command('2028-02-29T00:00:00+02:00')).toBe(0);
      expect(readIncidents(io)[0]?.meta.deadlineAt).toBe('2028-02-28T22:00:00.000Z');
    } finally { process.exitCode = previousExitCode ?? 0; rmSync(stateRoot, { recursive: true, force: true }); }
  });

  test('a late acceptance for the old owner cannot acknowledge the new owner notice', () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'case-owner-ack-'));
    const previousExitCode = process.exitCode;
    try {
      const policy = loadIncidentPolicy().policy!;
      const now = new Date('2026-12-22T00:00:00Z');
      const io = { stateRoot, policy };
      let exitCode: typeof process.exitCode;
      raise({ ...io, notify: () => {
        const program = new Command();
        registerCaseResolveCommand(program, { stateRoot, now: () => now, by: 'OP' });
        program.parse(['case', 'change-owner', 'race', '--owner', 'TC', '--deadline', '2026-12-22T01:00:00Z', '--cause', 'handoff'], { from: 'user' });
        exitCode = process.exitCode;
      } }, { key: 'race', owner: 'OP', coordinator: 'OP', severity: 'P1', detail: 'repair', by: 'sensor' }, now);
      expect(exitCode).toBe(0);
      expect(readIncidents(io)[0]?.meta.pendingNotices?.map(n => n.to)).toEqual(['TC']);
      const sent: string[] = [];
      tick({ ...io, notify: n => { sent.push(n.to); } }, now);
      expect(sent).toEqual(['TC']);
      expect(readIncidents(io)[0]?.meta.pendingNotices).toEqual([]);
    } finally { process.exitCode = previousExitCode ?? 0; rmSync(stateRoot, { recursive: true, force: true }); }
  });

  test('preserves history, persists the owner and clock, and refuses closed cases and invalid clocks', () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'case-owner-'));
    try {
      const policy = loadIncidentPolicy().policy!;
      const io = { stateRoot, policy };
      const now = new Date('2026-12-22T00:00:00Z');
      raise(io, { key: 'test:one', owner: 'OP', coordinator: 'OP', severity: 'P1', detail: 'repair', by: 'sensor' }, now);
      expect(changeOwner(io, 'test:one', { owner: 'TC', deadlineAt: '2026-12-22T01:00:00Z', by: 'OP', why: 'repair handoff' }, now)?.owner).toBe('TC');
      const read = readIncidents(io)[0]!;
      expect(read.owner).toBe('TC');
      expect(read.meta.holder).toBe('TC');
      expect(read.meta.deadlineAt).toBe('2026-12-22T01:00:00.000Z');
      expect(read.history.at(-1)?.why).toBe('owner OP → TC: repair handoff');
      expect(changeOwner(io, 'test:one', { owner: 'OP', deadlineAt: 'invalid', by: 'OP', why: 'bad' }, now)).toBeNull();
      resolve(io, 'test:one', { by: 'TC', why: 'fixed' }, now);
      expect(changeOwner(io, 'test:one', { owner: 'OP', deadlineAt: '2026-12-22T01:00:00Z', by: 'OP', why: 'late' }, now)).toBeNull();
      expect(readIncidents(io)[0]!.owner).toBe('TC');
    } finally { rmSync(stateRoot, { recursive: true, force: true }); }
  });
});
