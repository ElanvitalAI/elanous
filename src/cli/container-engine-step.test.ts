import { afterEach, expect, test } from 'bun:test';
import { applyContainerEngine, probeContainerEngine, removeContainerEngine } from './container-engine-step.js';
import { containerWorld, type ContainerWorld, type ContainerWorldOptions } from '../ux-sim/sim-world/cli/container-engine-world.js';

let world: ContainerWorld | undefined;
afterEach(() => { world?.close(); world = undefined; });
const make = (options?: ContainerWorldOptions) => (world = containerWorld(options));

test.each([
  ['ready', { packages: ['docker-ce', 'docker-compose-plugin'], engine: 'running' }],
  ['absent', {}],
  ['present-not-answering', { packages: ['docker-ce'], engine: 'stopped' }],
  ['shim-not-answering', { desktop: 'silent' }],
  ['unsupported-system', { os: 'fedora' }],
  ['no-wsl', { wsl: 'none' }],
  ['no-distribution', { wsl: 'empty' }],
] as [string, ContainerWorldOptions][])('the probe says %s and changes nothing', async (state, options) => {
  const { run, packages, has } = make(options);
  const before = packages();
  expect((await probeContainerEngine({ platform: 'wsl', run })).state).toBe(state as never);
  expect(packages()).toEqual(before);
  expect(has('var/lib/elanous')).toBe(false);
});

test('Docker Desktop\'s own system is never chosen, and a named system must exist', async () => {
  const { run } = make();
  expect((await probeContainerEngine({ platform: 'wsl', run })).distribution).toBe('Ubuntu');
  expect((await probeContainerEngine({ platform: 'wsl', distribution: 'Other', run })).state).toBe('no-distribution');
});

test('scripts reach Linux through stdin, not through the Windows command line', async () => {
  const { run, calls } = make();
  await applyContainerEngine({ platform: 'wsl', confirmed: true, run });
  const guest = calls.filter(call => call.args.includes('--exec'));
  expect(guest.some(call => call.script.includes('docker-compose-plugin'))).toBe(true);
  expect(guest.every(call => call.args.slice(-2).join(' ') === '/bin/bash -s' && call.script.length > 0)).toBe(true);
});

test('Linux without root asks through sudo, without a prompt when no terminal is there', async () => {
  const { run, calls } = make();
  expect(await applyContainerEngine({ platform: 'linux', confirmed: true, root: false, run })).toMatchObject({ ok: true, state: 'ready' });
  expect(calls.filter(call => call.command === 'sudo').every(call => call.args[0] === '-n')).toBe(true);
  expect(calls.some(call => call.command === 'wsl.exe')).toBe(false);
});

test('a stopped engine of the person is started, and undo leaves it installed', async () => {
  const { run, packages } = make({ packages: ['docker-ce', 'docker-compose-plugin'], engine: 'stopped' });
  expect(await applyContainerEngine({ platform: 'wsl', confirmed: true, run })).toMatchObject({ ok: true, state: 'ready', installed: [] });
  expect(await removeContainerEngine({ platform: 'wsl', confirmed: true, run })).toMatchObject({ ok: true, state: 'removed', removed: [] });
  expect(packages()).toContain('docker-ce');
});

test.each([['silent', 'wsl-silent'], ['fails', 'no-distribution']] as const)('a list that is or ends «%s» is %s, and undo touches nothing', async (word, state) => {
  const { run, packages } = make({ systems: ['Ubuntu'], list: [word], packages: ['docker-ce'], engine: 'running' });
  expect((await probeContainerEngine({ platform: 'wsl', run })).state).toBe(state);
  expect((await removeContainerEngine({ platform: 'wsl', confirmed: true, run })).ok).toBe(state === 'no-distribution');
  expect(packages()).toContain('docker-ce');
});

test('undo without a record removes nothing', async () => {
  const { run, packages } = make({ packages: ['docker-ce', 'docker-compose-plugin'], engine: 'running' });
  expect(await removeContainerEngine({ platform: 'wsl', confirmed: true, run })).toEqual({ ok: true, state: 'removed', removed: [], left: [] });
  expect(packages()).toContain('docker-ce');
});
