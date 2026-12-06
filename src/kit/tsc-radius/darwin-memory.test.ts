import { expect, test } from 'bun:test';
import { darwinAvailableBytes, hostMemory, parseDarwinVmStat } from './live.js';

const MBP_SAMPLE = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                              425893.
Pages active:                           3512004.
Pages inactive:                         3568637.
Pages speculative:                        21274.
Pages throttled:                              0.
Pages wired down:                        612345.
Pages purgeable:                              0.
"Translation faults":                 123456789.
`;

test('mbp-shaped vm_stat (16 KB pages) counts reclaimable inactive memory — ≈61 GB, not free ≈6.5 GB', () => {
  const bytes = parseDarwinVmStat(MBP_SAMPLE);
  expect(bytes).toBe((425893 + 3568637 + 21274) * 16384);
  expect(Math.round(bytes! / 1073741824)).toBe(61);
});

test('4096-byte page header · purgeable pages overlap the queues and are NOT added on top', () => {
  const text = `Mach Virtual Memory Statistics: (page size of 4096 bytes)
Pages free:                               1000.
Pages inactive:                           2000.
Pages speculative:                         300.
Pages purgeable:                            40.
`;
  expect(parseDarwinVmStat(text)).toBe(3300 * 4096);
});

test('overlap case — purgeable pages that all sit inside inactive are counted once, not twice', () => {
  const text = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                100.
Pages inactive:                            500.
Pages speculative:                          50.
Pages purgeable:                           500.
`;
  expect(parseDarwinVmStat(text)).toBe(650 * 16384);
});

test('unparsable input → null', () => {
  expect(parseDarwinVmStat('')).toBeNull();
  expect(parseDarwinVmStat('garbage')).toBeNull();
  expect(parseDarwinVmStat('Mach Virtual Memory Statistics: (page size of 4096 bytes)\nnothing here\n')).toBeNull();
});

const GIB = 1073741824;
const VM_STAT_4K = `Mach Virtual Memory Statistics: (page size of 4096 bytes)
Pages free:                             262144.
Pages inactive:                         262144.
Pages speculative:                           0.
Pages purgeable:                        262144.
`;

test('darwinAvailableBytes wires the vm_stat process boundary to the parser', () => {
  expect(darwinAvailableBytes(() => ({ status: 0, stdout: VM_STAT_4K }))).toBe(2 * GIB);
  expect(darwinAvailableBytes(() => ({ status: 1, stdout: VM_STAT_4K }))).toBeNull();
  expect(darwinAvailableBytes(() => ({ status: null, stdout: '' }))).toBeNull();
  expect(darwinAvailableBytes(() => ({ status: 0, stdout: 'garbage' }))).toBeNull();
  expect(darwinAvailableBytes(() => { throw new Error('ENOENT'); })).toBeNull();
});

test('hostMemory on darwin: vm_stat success → parsed bytes · failure → freemem() · other platforms ignore vm_stat', () => {
  const missing = '/nonexistent/meminfo';
  const freemem = () => 3 * GIB;
  const totalmem = () => 64 * GIB;
  const ok = () => ({ status: 0, stdout: VM_STAT_4K });
  expect(hostMemory(missing, 'darwin', { vmStat: ok, freemem, totalmem })).toEqual({ totalGb: 64, availableGb: 2 });
  expect(hostMemory(missing, 'darwin', { vmStat: () => ({ status: 1, stdout: '' }), freemem, totalmem })).toEqual({ totalGb: 64, availableGb: 3 });
  expect(hostMemory(missing, 'darwin', { vmStat: () => { throw new Error('ENOENT'); }, freemem, totalmem })).toEqual({ totalGb: 64, availableGb: 3 });
  expect(hostMemory(missing, 'freebsd', { vmStat: ok, freemem, totalmem })).toEqual({ totalGb: 64, availableGb: 3 });
});
