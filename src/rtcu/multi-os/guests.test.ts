import { describe, expect, test } from 'bun:test';
import { readGuests } from './guests.js';
import type { PrlRun } from '../../land-graph/win-scenario-prlctl-transport.js';

describe('guest discovery', () => {
  const calls: string[][] = [];
  const run: PrlRun = (args) => {
    calls.push(args);
    return { status: 0, stdout: JSON.stringify(args.includes('-a') ? [
      { uuid: 'a', name: 'Work PC', status: 'suspended' },
      { uuid: 'b', name: 'Other PC', status: 'running' },
    ] : [{ OS: 'win-11', Hardware: { memory: { size: '6144Mb' } } }]) };
  };
  const ports = { run, license: () => 'status="ACTIVE"\nedition="pro"', freeMb: () => 21000, ours: (id: string) => id === 'a', signedIn: () => true };
  test('shows the owned and personal PCs without changing them', () => {
    calls.length = 0;
    expect(readGuests(ports)).toEqual({ found: true, edition: 'pro', fits: 2, say: 'A virtual PC is ready for work.', guests: [
      { id: 'a', name: 'Work PC', state: 'suspended', windows: true, ours: true, memoryMb: 6144, signedIn: true, can: 'ready', why: 'Ready for work.' },
      { id: 'b', name: 'Other PC', state: 'running', windows: true, ours: false, memoryMb: 6144, signedIn: true, can: 'not-yet', why: 'This virtual PC belongs to you.' },
    ] });
    expect(calls.every(args => args[0] === 'list')).toBe(true);
  });
  test('leaves sign-in of a sleeping guest to the run, refuses missing memory', () => {
    expect(readGuests({ ...ports, signedIn: () => null }).guests[0]?.why).toBe('Ready for work. Sign-in is checked when it starts.');
    expect(readGuests({ ...ports, freeMb: () => 9000 }).say).toBe('There is not enough free memory.');
    expect(readGuests({ ...ports, license: () => 'status="ACTIVE"\nedition="standard"' }).say).toBe('This Parallels edition cannot be driven by commands.');
  });
  test('does not confuse failure with an empty list', () => {
    expect(readGuests({ ...ports, run: () => ({ status: null, stdout: '', timedOut: true }) }).say).toBe('Could not look at virtual PCs.');
    expect(readGuests({ ...ports, run: () => ({ status: null, stdout: '', stderr: 'ENOENT' }) }).say).toBe('Parallels is not available.');
    expect(readGuests({ ...ports, run: () => ({ status: 0, stdout: 'oops' }) }).say).toBe('Could not look at virtual PCs.');
  });
});
