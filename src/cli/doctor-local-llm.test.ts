import { describe, expect, test } from 'bun:test';
import { Command } from 'commander';
import { formatDoctorReport, registerDoctorCommand, runDoctor } from './doctor-cli.js';
import { formatDoctorLocalLlm, localInventory, probeDoctorLocalLlm, recommendDoctorLocalLlm } from './doctor-local-llm.js';
import type { LlmInventory, LlmModel, LlmNode } from '../llm/local-manager/types.js';
import type { UserConfig } from '../user-config/types.js';

const node: LlmNode = {
  id: 'local', label: 'local', isLocal: true, lastProbedAt: 1, reachable: true,
  runtimes: ['lmstudio'], lmstudioBaseUrl: 'http://127.0.0.1:1234/v1',
};
const model = (id: string, runtime: LlmModel['runtime'] = 'lmstudio'): LlmModel =>
  ({ id, label: id, runtime, nodeId: 'local', probedAt: 1 });
const inventory = (nodes: LlmNode[] = [], models: LlmModel[] = []): LlmInventory =>
  ({ nodes, models, at: 1, cached: false, warnings: [] });

async function cli(probe: () => Promise<LlmInventory>, args: string[] = []) {
  const output: string[] = [];
  const exitCodes: number[] = [];
  const program = new Command();
  const env = { NODE_ENV: 'test' as const };
  const deps = {
    repositoryRoot: '/repo',
    readFile: (path: string) => path === '/repo/.env.example' ? 'KEY=\n' : '',
    exists: () => false, env,
    userConfig: { registry: { discovery: { firecrawl: {} } } } as UserConfig,
    readiness: { provider: 'auto' },
    localLlmInventory: probe,
  };
  registerDoctorCommand(program, {
    ...deps, out: { log: (line) => output.push(line) }, setExitCode: (code) => exitCodes.push(code),
  });
  await program.parseAsync(['doctor', ...args], { from: 'user' });
  return { output: output[0]!, exitCodes, baseline: runDoctor(deps), env };
}

describe('doctor local LLM', () => {
  test('doctor test dependencies carry an explicit test environment', async () => {
    const result = await cli(async () => inventory());
    expect(result.env.NODE_ENV).toBe('test');
  });

  test('reachable LM Studio shows its address, model count and names in human and JSON, keeping existing fields', async () => {
    const probe = async () => inventory([node], [model('alpha'), model('beta')]);
    const human = await cli(probe);
    const json = await cli(probe, ['--json']);
    const parsed = JSON.parse(json.output);
    expect(human.output).toContain('Local LLM:\n  lmstudio · http://127.0.0.1:1234/v1 · 닿음 · 모델 2개 · alpha, beta');
    expect(parsed.localLlm).toEqual({ nodes: [{ kind: 'lmstudio', baseUrl: node.lmstudioBaseUrl, reachable: true, models: ['alpha', 'beta'] }], timedOut: false, chip: expect.any(String), localFitCandidates: [] });
    const { localLlm: _localLlm, ...existing } = parsed;
    expect(existing).toEqual(human.baseline);
    expect(human.output).toBe(`${formatDoctorReport(human.baseline)}\nLocal LLM:\n  lmstudio · http://127.0.0.1:1234/v1 · 닿음 · 모델 2개 · alpha, beta`);
    expect(json.exitCodes).toEqual([]);
  });

  test('empty inventory prints the guidance and JSON nodes is empty', async () => {
    const probe = async () => inventory();
    const human = await cli(probe);
    const json = await cli(probe, ['--json']);
    expect(human.output).toContain('Local LLM:\n  로컬 LLM 서버를 찾지 못했다 — Ollama(:11434) · LM Studio(:1234) 를 띄우면 여기 보인다');
    expect(JSON.parse(json.output).localLlm).toEqual({ nodes: [], timedOut: false, chip: expect.any(String), localFitCandidates: [] });
    expect(human.exitCodes).toEqual([]);
  });

  test('an unobserved inventory keeps the stable node report without hardware claims', async () => {
    const result = await probeDoctorLocalLlm(async () => ({ ...inventory(), at: 0 }), 100, () => {
      throw new Error('hardware must not be read for an unobserved inventory');
    });
    expect(result).toEqual({ nodes: [], timedOut: false });
  });

  test('remote nodes and their models never appear in the Local LLM section or JSON', async () => {
    const remote: LlmNode = {
      ...node, id: 'remote', label: 'remote', isLocal: false,
      lmstudioBaseUrl: 'http://remote.example:1234/v1',
    };
    const probe = async () => inventory([node, remote], [model('local-model'), { ...model('remote-model'), nodeId: remote.id }]);
    const human = await cli(probe);
    const json = await cli(probe, ['--json']);
    expect(human.output).toContain('Local LLM:\n  lmstudio · http://127.0.0.1:1234/v1 · 닿음 · 모델 1개 · local-model');
    expect(human.output).not.toContain('remote.example');
    expect(human.output).not.toContain('remote-model');
    expect(JSON.parse(json.output).localLlm).toEqual({
      nodes: [{ kind: 'lmstudio', baseUrl: node.lmstudioBaseUrl, reachable: true, models: ['local-model'] }],
      timedOut: false, chip: expect.any(String), localFitCandidates: [],
    });
    const onlyRemote = await cli(async () => inventory([remote], [{ ...model('remote-model'), nodeId: remote.id }]));
    expect(onlyRemote.output).toContain('Local LLM:\n  로컬 LLM 서버를 찾지 못했다');
    expect(onlyRemote.output).not.toContain('remote.example');
  });

  test('inventory lookup failure is not reported as no servers and does not change doctor exit code', async () => {
    const failed = async (): Promise<LlmInventory> => { throw new Error('inventory unavailable'); };
    const human = await cli(failed);
    const json = await cli(failed, ['--json']);
    expect(human.output).toContain('Local LLM:\n  로컬 LLM 인벤토리를 조회하지 못했다');
    expect(human.output).not.toContain('로컬 LLM 서버를 찾지 못했다');
    expect(JSON.parse(json.output).localLlm).toEqual({ nodes: [], timedOut: false, failed: true });
    expect(human.exitCodes).toEqual([]);
    expect(json.exitCodes).toEqual([]);
  });

  test('a hanging inventory times out within 3 seconds and does not change doctor exit code', async () => {
    const never = () => new Promise<LlmInventory>(() => {});
    const started = Date.now();
    const human = await cli(never);
    const json = await cli(never, ['--json']);
    expect(Date.now() - started).toBeLessThan(7000);
    expect(human.output).toContain('Local LLM:\n  시간 초과');
    expect(JSON.parse(json.output).localLlm).toEqual({ nodes: [], timedOut: true });
    expect(human.exitCodes).toEqual([]);
    expect(json.exitCodes).toEqual([]);
  }, 9000);

  test('cached address of a runtime that is no longer reachable is marked 안 닿음', async () => {
    const result = await probeDoctorLocalLlm(async () => inventory([
      { ...node, reachable: false, runtimes: [] },
    ]));
    expect(result.nodes).toHaveLength(1);
    expect(result.nodes[0]?.kind).toBe('lmstudio');
    expect(result.nodes[0]?.baseUrl).toBe('http://127.0.0.1:1234/v1');
    expect(result.nodes[0]?.reachable).toBe(false);
    expect(result.nodes[0]?.models).toHaveLength(0);
    expect(formatDoctorLocalLlm(result).join('\n')).toContain('lmstudio · http://127.0.0.1:1234/v1 · 안 닿음 · 모델 0개');
  });

  test('per-runtime rows keep models separate and show only the first five names', async () => {
    const result = await probeDoctorLocalLlm(async () => inventory([
      { ...node, runtimes: ['lmstudio', 'ollama'], ollamaBaseUrl: 'http://127.0.0.1:11434/v1' },
    ], [...Array.from({ length: 6 }, (_, i) => model(`model-${i}`)), model('ollama-one', 'ollama')]));
    expect(result.nodes).toHaveLength(2);
    expect(result.nodes.find((row) => row.kind === 'ollama')?.models).toEqual(['ollama-one']);
    expect(result.nodes.find((row) => row.kind === 'lmstudio')?.models).toHaveLength(6);
    expect(formatDoctorLocalLlm(result).join('\n')).not.toContain('model-5');
  });
});

describe('localInventory — doctor probes only this machine', () => {
  test('remote fleet nodes are never probed; the local node gets the runtimes that answered', async () => {
    const probed: string[] = [];
    const answer = (reachable: boolean) => async (node: { id: string }) => { probed.push(node.id); return { reachable, models: [], warnings: [] }; };
    const local = { id: 'local', label: 'local', isLocal: true, lastProbedAt: 1, reachable: false, runtimes: [] } as unknown as LlmNode;
    const remote = { id: 'msb1', label: 'msb1', isLocal: false, lastProbedAt: 1, reachable: false, runtimes: [] } as unknown as LlmNode;
    const inv = await localInventory({ nodes: () => [local, remote], probes: { lmstudio: answer(true), ollama: answer(false), mlx: answer(false), docker: answer(false) } });
    expect(new Set(probed)).toEqual(new Set(['local']));
    expect(inv.nodes.map((n) => [n.id, n.reachable, n.runtimes])).toEqual([['local', true, ['lmstudio']]]);
  });
});

test('size candidates exclude remote, unreachable, unknown, invalid, oversized and incompatible MLX models', async () => {
  const local = { ...node, runtimes: ['lmstudio', 'mlx'] as LlmNode['runtimes'] };
  const remote = { ...node, id: 'remote', isLocal: false };
  const items: LlmModel[] = [
    { ...model('cap'), sizeBytes: 8 }, { ...model('over'), sizeBytes: 9 },
    { ...model('unknown') }, { ...model('zero'), sizeBytes: 0 },
    { ...model('nan'), sizeBytes: NaN }, { ...model('mlx', 'mlx'), format: 'mlx', sizeBytes: 1 },
    { ...model('remote'), nodeId: 'remote', sizeBytes: 1 },
  ];
  const run = (availableBytes: number) => probeDoctorLocalLlm(async () => inventory([local, remote], items), 100, () => ({ chip: 'x64', availableBytes }));
  expect((await run(8)).localFitCandidates).toEqual([{ id: 'cap', runtime: 'lmstudio', sizeBytes: 8 }]);
  expect((await run(0)).localFitCandidates).toEqual([]);
  expect((await run(NaN)).localFitCandidates).toEqual([]);
  expect((await probeDoctorLocalLlm(async () => inventory([{ ...local, reachable: false }], items), 100, () => ({ chip: 'x64', availableBytes: 8 }))).localFitCandidates).toEqual([]);
});


test('doctor accepts a partial environment without inheriting the host', () => {
  const env: Record<string, string | undefined> = {};
  const report = runDoctor({
    env,
    repositoryRoot: '/repo',
    readFile: path => path === '/repo/.env.example' ? 'KEY=\n' : '',
    exists: () => false,
    userConfig: { registry: { discovery: { firecrawl: {} } } } as UserConfig,
    readiness: { provider: 'auto' },
  });
  expect(report.ok).toBe(true);
  expect(env.NODE_ENV).toBeUndefined();
});

test('only successful local inference produces measured words per second', async () => {
  const input = await probeDoctorLocalLlm(async () => inventory([node], [
    { ...model('works'), sizeBytes: 4 }, { ...model('fails'), sizeBytes: 4 },
    { ...model('empty'), sizeBytes: 4 }, { ...model('too-big'), sizeBytes: 9 },
  ]), 100, () => ({ chip: 'x64', availableBytes: 8 }));
  let time = 0;
  const seen: string[] = [];
  const result = await recommendDoctorLocalLlm(input, { now: () => time, chat: async (_url, id) => {
    seen.push(id); time += 2000;
    if (id === 'fails') throw new Error('out of memory');
    return id === 'empty' ? '  ' : 'one two three four';
  } });
  expect(seen).toEqual(['works', 'fails', 'empty']);
  expect(result.recommendations).toEqual([{ id: 'works', runtime: 'lmstudio', wordsPerSecond: 2 }]);
  expect(formatDoctorLocalLlm(result).join('\n')).toContain('Recommended: works (lmstudio) · 2.0 words/s measured here');
  expect((await recommendDoctorLocalLlm({ ...input, nodes: input.nodes.map(n => ({ ...n, baseUrl: 'https://example.com/v1' })) }, { chat: async () => { throw new Error('must not call remote'); } })).recommendations).toEqual([]);
});
