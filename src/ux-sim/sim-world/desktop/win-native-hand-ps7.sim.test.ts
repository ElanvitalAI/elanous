import { expect, test } from 'bun:test';
import { PassThrough } from 'node:stream';
import { createInterface } from 'node:readline';
import helperScript from '../../../../apps/desktop/src/native-hand-win.ps1' with { type: 'text' };
import { lineHelper, type LineChild } from '../../../../apps/desktop/src/computer-use-engine.js';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { checkHelperScript, runNativeHandPs7, SCENE_TIMEOUT_MS, simWorldScenarios, type MakeHelper } from './win-native-hand-ps7.js';

const seed = () => 0.5;

test('WIN-NATIVE-HAND-PS7 is registered in desktop and passes through the real line protocol', async () => {
  const pack = loadSimWorldPack('desktop', SIM_WORLD_PACK_ROOT);
  expect(pack.scenarios.some(({ id }) => id === 'WIN-NATIVE-HAND-PS7')).toBe(true);
  const events: [string, unknown][] = [];
  const ctx = { seed: 1, random: seed, recorder: { event: (name: string, data: unknown) => { events.push([name, data]); } } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events.map(([name]) => name)).toEqual(['desktop.hand-ps7.scene', 'desktop.hand-ps7.real-machine']);
  expect((events[1]![1] as { status: string }).status).toBe('pending');
}, 30000);

/**
 * Mutation: the pair check off — every reply line is taken as the answer to the latest request sent (what a
 * one-at-a-time caller is waiting on), so the engine pairs by arrival instead of by id: the 5.1 lag shape.
 */
const pairByArrival: MakeHelper = child => {
  let latest: string | undefined;
  const stdin = new PassThrough();
  stdin.on('data', chunk => {
    for (const line of String(chunk).split('\n').filter(Boolean)) latest = String((JSON.parse(line) as { id: string }).id);
    child.stdin.write(chunk);
  });
  const stdout = new PassThrough();
  createInterface({ input: child.stdout }).on('line', line => {
    const reply = JSON.parse(line) as Record<string, unknown>;
    if (reply.id !== undefined && latest !== undefined) reply.id = latest;
    stdout.write(JSON.stringify(reply) + '\n');
  });
  const wrapped: LineChild = { stdin, stdout, kill: () => child.kill(), on: (event, listener) => child.on(event, listener) };
  return lineHelper('windows', wrapped, { replyTimeoutMs: SCENE_TIMEOUT_MS });
};

test('mutation RED: pairing replies by arrival instead of id mis-pairs the burst', async () => {
  const outcome = await runNativeHandPs7(seed, pairByArrival);
  expect(outcome.ok).toBe(false);
  expect((outcome as { reason?: string }).reason).toContain('pwsh 7: N replies paired');
}, 30000);

test('mutation RED: the helper reading Console.In again (the 5.1 synchronized, OEM-code-page reader)', async () => {
  const mutated = helperScript.replace('Console.OpenStandardInput()', 'Console.In');
  expect(checkHelperScript(mutated)).toContain('missing: raw stdin stream');
  const outcome = await runNativeHandPs7(seed, undefined, mutated);
  expect(outcome.ok).toBe(false);
  expect((outcome as { reason?: string }).reason).toContain('helper script contract');
}, 30000);

test('static contract catches dollar-input, Start-Sleep polling and a missing hello', () => {
  expect(checkHelperScript(helperScript + '\n$x = $Input')).toContain('forbidden: dollar-input (the host would read stdin too)');
  expect(checkHelperScript(helperScript + '\nStart-Sleep -Milliseconds 1')).toContain('forbidden: Start-Sleep in the request loop');
  expect(checkHelperScript(helperScript.replace("event = 'hello'", "event = 'hi'"))).toContain('missing: hello with host and version');
});
