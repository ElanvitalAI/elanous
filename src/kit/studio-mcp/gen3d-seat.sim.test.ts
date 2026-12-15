import { basename, dirname } from 'node:path';
import { expect, test } from 'bun:test';
import { readFile, readdir } from 'node:fs/promises';
import {
  callStudio, fakeSeatRunner, runStudioCore, studioFixture,
} from '../../ux-sim/sim-world/desktop/atelier-mcp-surface-min.js';
import type { Gen3dRunner } from './commands/gen3d.js';
import { studioMcpPolicy } from './connect.js';

test('a seat drives a relay job and keeps credentials out of the model response and output', runStudioCore);

test('without a seat there is guidance and no provider call', () => studioFixture(async ({ cwd, image }) => {
  const seat = fakeSeatRunner('absent');
  const { result } = await callStudio({ cwd, runner: seat.runner }, image);
  expect(result).toMatchObject({ isError: false, structuredContent: { code: 'no-credit' } });
  expect(seat.calls).toEqual([]);
}));

for (const state of ['withdrawn', 'used-up'] as const) {
  test(`a ${state} seat yields the class refusal and leaves no hold`, () => studioFixture(async ({ cwd, image }) => {
    const seat = fakeSeatRunner(state);
    const { result } = await callStudio({ cwd, runner: seat.runner }, image);
    expect(result).toMatchObject({ isError: false, structuredContent: { code: 'seat-ended' } });
    expect(result.content).toEqual([{ type: 'text', text: studioMcpPolicy.refusals['seat-ended'].en }]);
    expect(seat.calls).toEqual(['/v1/grant/run']);
    expect(seat.holds).toBe(0);
    expect((await readdir(cwd)).sort()).toEqual(['Users', 'photo.png']);
  }));
}

test('relative image paths resolve from the server cwd, where the default GLB is saved', () => studioFixture(async ({ cwd, image }) => {
  const seat = fakeSeatRunner('active');
  const { result } = await callStudio({ cwd, runner: seat.runner }, basename(image));
  const path = result.structuredContent.glb_path!;
  expect(dirname(path)).toBe(cwd);
  expect((await readFile(path)).subarray(0, 4).toString()).toBe('glTF');
}));

test('an invalid GLB is refused without creating an output', () => studioFixture(async ({ cwd, image }) => {
  const runner: Gen3dRunner = { run: async () => ({ glb: Buffer.from('bad'), engine: 'meshy', source: 'seat' }) };
  const { result } = await callStudio({ cwd, runner }, image);
  expect(result.structuredContent.code).toBe('engine-unavailable');
  expect((await readdir(cwd)).sort()).toEqual(['Users', 'photo.png']);
}));
