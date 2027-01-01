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
      { id: 'b', name: 'Other PC', state: 'running', windows: true, ours: false, memoryMb: 6144, signedIn: true, can: 'not-yet', why: 'This virtual PC is not assigned to this work. Choose an assigned work virtual PC instead.' },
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
    expect(readGuests({ ...ports, run: () => ({ status: null, stdout: '', stderr: 'ENOENT' }) }).say).toBe('Parallels is not installed or its command is unavailable. Install Parallels Desktop and enable its command-line tools, then try again.');
    expect(readGuests({ ...ports, run: () => ({ status: 0, stdout: 'oops' }) }).say).toBe('Could not look at virtual PCs.');
  });
});

test('unavailable rows explain what to do when discovery is incomplete', () => {
  const item = { uuid: 'work', name: 'Work PC', status: 'running' };
  const info = { OS: 'win-11', Hardware: { memory: { size: '4096Mb' } } };
  const cases = [
    { name: 'unknown state', item: { ...item, status: 'mystery' }, info, sign: true, free: 32000, license: 'status=ACTIVE\nedition=pro', why: 'Cannot tell its state. Check the virtual PC in Parallels and try again.' },
    { name: 'unknown OS', item, info: {}, sign: true, free: 32000, license: 'status=ACTIVE\nedition=pro', why: 'Cannot confirm this is Windows. Check the virtual PC settings and try again.' },
    { name: 'zero memory', item, info: { OS: 'win-11', Hardware: { memory: { size: '0Mb' } } }, sign: true, free: 32000, license: 'status=ACTIVE\nedition=pro', why: 'Cannot tell its memory. Check the virtual PC memory settings and try again.' },
    { name: 'unknown free memory', item, info, sign: true, free: null, license: 'status=ACTIVE\nedition=pro', why: 'Cannot tell how much memory is free. Check memory on the Mac and try again.' },
    { name: 'no free memory', item, info, sign: true, free: 0, license: 'status=ACTIVE\nedition=pro', why: 'There is not enough free memory. Free memory on the Mac and try again.' },
    { name: 'unknown sign-in', item, info, sign: null, free: 32000, license: 'status=ACTIVE\nedition=pro', why: 'Cannot confirm sign-in. Check the Windows session and try again.' },
    { name: 'signed out', item, info, sign: false, free: 32000, license: 'status=ACTIVE\nedition=pro', why: 'No one is signed in. Sign in to Windows on this virtual PC.' },
    { name: 'unknown license', item, info, sign: true, free: 32000, license: null, why: 'Cannot tell whether Parallels commands are available. Check the license and command-line tools, then try again.' },
    { name: 'unsupported edition', item, info, sign: true, free: 32000, license: 'status=ACTIVE\nedition=standard', why: 'This Parallels edition cannot be driven by commands. Use a Pro or Business edition.' },
  ];
  for (const row of cases) {
    const report = readGuests({ run: args => ({ status: 0, stdout: JSON.stringify(args.includes('-a') ? [row.item] : [row.info]) }),
      ours: () => true, signedIn: () => row.sign, freeMb: () => row.free, license: () => row.license });
    expect({ name: row.name, state: report.guests[0]?.state, can: report.guests[0]?.can, why: report.guests[0]?.why }).toEqual({
      name: row.name, state: row.name === 'unknown state' ? 'unknown' : 'running', can: 'not-yet', why: row.why,
    });
  }
});

test('a broken detail read stays unavailable and a later read recovers', () => {
  let broken = true;
  const report = () => readGuests({
    run: args => args.includes('-a') ? { status: 0, stdout: '[{"uuid":"work","name":"Work PC","status":"running"}]' }
      : broken ? { status: null, stdout: '', timedOut: true } : { status: 0, stdout: '[{"OS":"win-11","Hardware":{"memory":{"size":"4096Mb"}}}]' },
    ours: () => true, signedIn: () => true, freeMb: () => 32000, license: () => 'status=ACTIVE\nedition=pro',
  });
  expect(report().guests[0]).toMatchObject({ state: 'running', can: 'not-yet', why: 'Cannot confirm this is Windows. Check the virtual PC settings and try again.' });
  broken = false;
  expect(report().guests[0]).toMatchObject({ state: 'running', can: 'ready', why: 'Ready for work.' });
});

test('empty discovery and the capacity boundary remain distinct', () => {
  const make = (items: unknown[], freeMb: number) => readGuests({
    run: args => ({ status: 0, stdout: JSON.stringify(args.includes('-a') ? items : [{ OS: 'win-11', Hardware: { memory: { size: '4096Mb' } } }]) }),
    ours: () => true, signedIn: () => true, freeMb: () => freeMb, license: () => 'status=ACTIVE\nedition=pro',
  });
  expect(make([], 0)).toMatchObject({ found: true, fits: 0, guests: [], say: 'No virtual PCs were found.' });
  const work = [{ uuid: 'work', name: 'Work PC', status: 'running' }];
  expect(make(work, 8192)).toMatchObject({ fits: 0, guests: [{ state: 'running', can: 'not-yet', why: 'There is not enough free memory. Free memory on the Mac and try again.' }] });
  expect(make(work, 100000)).toMatchObject({ fits: 4, guests: [{ state: 'running', can: 'ready', why: 'Ready for work.' }] });
});
