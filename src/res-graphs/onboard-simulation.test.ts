import { describe, expect, test } from 'bun:test';
import { OnboardSimulation, type SimulatedHost } from './onboard-simulation';

const host = (): SimulatedHost => ({ detection: { os: 'linux', cpus: 16, ramBytes: 42_000_000_000, container: 'docker', wsl: true, windowsPeer: 'lan-windows' }, sanitizePass: true, pregatePass: true, podPass: true });
const empty = { ledger: false, els: false, pregatePool: false };
describe('isolated onboarding', () => {
  test('onboard request registers all three simulated registries and returns receipt', () => {
    const sim = new OnboardSimulation({ 'lan-x': host() });
    expect(sim.run('res:onboard:lan-x')).toEqual({ outcome: 'registered', host: 'lan-x', receipt: { ledger: true, els: true, pregatePool: true, simulated: true } });
    expect(sim.membership('lan-x')).toEqual({ ledger: true, els: true, pregatePool: true });
    expect(sim.registered('lan-x')?.windowsPeer).toBe('lan-windows');
  });
  for (const [step, changes] of [
    ['sanitize', { sanitizePass: false }], ['pregate', { pregatePass: false }], ['pod', { podPass: false }], ['pod', { podPass: undefined }],
  ] as const) test(`${step} failure leaves all registries empty`, () => {
    const sim = new OnboardSimulation({ 'lan-x': { ...host(), ...changes } });
    expect(sim.run('res:onboard:lan-x')).toMatchObject({ outcome: 'incident', step, simulated: true });
    expect(sim.membership('lan-x')).toEqual(empty);
  });
  test('missing or invalid discovery cannot register', () => {
    const sim = new OnboardSimulation({ 'lan-x': { ...host(), detection: { ...host().detection, cpus: 0 } } });
    expect(sim.run('res:onboard:lan-x')).toMatchObject({ outcome: 'incident', step: 'detect' });
    expect(sim.run('res:onboard:unknown')).toMatchObject({ outcome: 'incident', step: 'detect' });
    expect(sim.membership('lan-x')).toEqual(empty);
  });
  test('no container skips pod; malformed request is rejected', () => {
    const sim = new OnboardSimulation({ 'lan-x': { ...host(), detection: { ...host().detection, container: 'none' }, podPass: undefined } });
    expect(() => sim.run('res:onboard:../../lan-x')).toThrow();
    expect(sim.run('res:onboard:lan-x').outcome).toBe('registered');
  });
  test('constructor snapshots simulated input and reads do not expose state', () => {
    const data = host(); const sim = new OnboardSimulation({ 'lan-x': data });
    data.sanitizePass = false;
    expect(sim.run('res:onboard:lan-x').outcome).toBe('registered');
    const copy = sim.registered('lan-x')!; copy.cpus = 1;
    expect(sim.registered('lan-x')?.cpus).toBe(16);
  });
});
