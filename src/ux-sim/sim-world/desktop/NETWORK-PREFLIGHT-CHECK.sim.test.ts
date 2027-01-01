import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './NETWORK-PREFLIGHT-CHECK.js';
import { Command } from 'commander';
import { registerDoctorCommand } from '../../../cli/doctor-cli.js';
import { preflightPolicy, runNetworkPreflight, type FetchLike } from '../../../cli/network-preflight.js';

// 출처: 내부 문서 `DESKTOP-APP` — a fake fetch, no network; 10 s is a ceiling for slow gate hosts
const TIMEOUT_MS = 10_000;

test('NETWORK-PREFLIGHT-CHECK: registry + our domain blocked → named · alternatives · one IT request (mutation RED)', async () => {
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  for (const scenario of simWorldScenarios) {
    const res = await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: '', random: () => 0,
      device: () => { throw new Error('no device'); }, readProduct: () => { throw new Error('Unexpected product read'); }, recorder });
    expect(res).toEqual({ ok: true });
  }
  expect(events).toEqual(['desktop.network-preflight.blocked-two', 'desktop.network-preflight.doctor', 'desktop.network-preflight.mutation', 'desktop.network-preflight.windows-direct']);
}, TIMEOUT_MS);

test('NETWORK-PREFLIGHT-CHECK: doctor observation is recorded exactly once per scenario run', async () => {
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  const scenario = simWorldScenarios[0]!;
  const result = await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: '', random: () => 0,
    device: () => { throw new Error('no device'); }, readProduct: () => { throw new Error('Unexpected product read'); }, recorder });
  expect(result).toEqual({ ok: true });
  expect(events.filter((event) => event === 'desktop.network-preflight.doctor')).toEqual(['desktop.network-preflight.doctor']);
}, TIMEOUT_MS);

// This exercises the real preflight and CLI formatter with a fake network. HEAD probes are
// outbound requests; the assertion is only that the probes do not transmit a report body.
test('mixed pass / blocked / slow with proxy → CLI prints local IT request without sending its contents', async () => {
  const policy = { ...preflightPolicy(), slowMs: 25, timeoutMs: TIMEOUT_MS };
  const requests: { url: string; init: RequestInit | undefined }[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    requests.push({ url, init });
    if (new URL(url).host === 'chatgpt.com') await new Promise((resolve) => setTimeout(resolve, 60));
    return { status: new URL(url).host === 'updates.elanous.ai' ? 407 : 200 };
  };
  const report = await runNetworkPreflight({ policy, fetchImpl, platform: 'linux', env: { HTTPS_PROXY: 'http://user:secret@proxy.example:8080' } });
  expect(report.blocked).toEqual(['updates-cdn']);
  expect(report.slow).toEqual(['chatgpt']);
  expect(report.results.find((r) => r.id === 'github-mirror')?.status).toBe('pass');
  expect(report.proxy.env).toEqual(['HTTPS_PROXY=http://proxy.example:8080']);
  expect(report.itRequest?.en).toContain('updates.elanous.ai');
  expect(report.itRequest?.en).toContain('chatgpt.com');
  expect(requests).toHaveLength(policy.targets.length);
  expect(requests.every(({ init }) => init?.method === 'HEAD' && !init.body && init.redirect === 'manual')).toBe(true);

  const output: string[] = [];
  const exits: number[] = [];
  const program = new Command();
  registerDoctorCommand(program, { networkPreflight: async () => report, out: { log: (line) => output.push(line) }, err: { error: () => undefined }, setExitCode: (code) => exits.push(code) });
  await program.parseAsync(['doctor', 'network'], { from: 'user' });
  const text = output.join('\n');
  expect(text).toContain('updates.elanous.ai');
  expect(text).toContain('chatgpt.com');
  expect(text).toContain('고객 IT 요청 문안');
  expect(text).not.toContain('secret');
  expect(exits).toEqual([1]);
  expect(requests).toHaveLength(policy.targets.length);
}, TIMEOUT_MS);
