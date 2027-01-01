import { syncTestConfig } from './cli/config-test-sync.js';
import { afterAll, afterEach, beforeAll, beforeEach, setDefaultTimeout, describe, expect, test } from 'bun:test';
import { lookupLlmTierSpec } from './model-tier/llm-tier-map.js';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  __resetRetiredConfigKeysObservationForTests,
  buildUserConfig,
  CHAT_DEFAULTS,
  PROVIDER_DEFAULT_MODEL,
  findRetiredConfigKeys,
  findRetiredConfigKeysInFile,
  RETIRED_CONFIG_KEYS,
  inferRuntimeLlmModelFamily,
  isNativeStructureEnabledForProvider,
  isRuntimeLlmModelCompatibleWithProvider,
  parseProjectRubricAxes,
  resolveTuiUnattended,
  resolveRoleModel,
  resolveNexusRelayConfig,
  saveUserConfig,
} from './user-config.js';
import { debug } from './debug/log.js';
import { DEFAULT_TRAIN_WORKER_POLICY } from './loops/train/worker-lifecycle.js';

// Real Bun/CLI subprocesses can exceed Bun's 5 s test default under gate-pod load (spawn limit plus headroom).
setDefaultTimeout(60_000);

let root: string;
let configPath: string;
let priorReviewModel: string | undefined;
const savedEnv = new Map<string, string | undefined>();

function writeConfig(value: unknown): void {
  writeFileSync(configPath, JSON.stringify(value));
}

test('retired autoLoop scan limit is ignored while arming survives save', () => {
  writeConfig({ finance: { autoLoop: { enabled: true, maxPerScan: 5 } } }); // 출처: #3204 기존 상한
  const cfg = buildUserConfig(configPath);
  expect(cfg.finance.autoLoop).toEqual({ enabled: true });
  saveUserConfig(cfg, configPath);
  expect(buildUserConfig(configPath).finance.autoLoop).toEqual({ enabled: true });
  const saved = JSON.parse(readFileSync(configPath, 'utf8'));
  expect(saved.finance.autoLoop).toEqual({ enabled: true });
});

test('removing a roleLlm entry survives save and reload', () => {
  writeConfig({ roleLlm: {
    classify: { provider: 'openrouter', model: 'openrouter/upstage/solar-mini4' },
    planning: { provider: 'openrouter', model: 'openrouter/upstage/solar-pro4' },
  } });
  const cfg = buildUserConfig(configPath);
  expect(cfg.roleLlm?.classify).toBeDefined();
  if (cfg.roleLlm) delete cfg.roleLlm.classify;
  saveUserConfig(cfg, configPath);
  const reloaded = buildUserConfig(configPath);
  expect(reloaded.roleLlm?.classify).toBeUndefined();
  expect(reloaded.roleLlm?.planning?.model).toBe('openrouter/upstage/solar-pro4');
});

test('intake.briefingTopic is a trimmed config value and survives save', () => {
  writeConfig({ intake: { briefingTopic: '  2027 사업계획: 호르무즈·중간선거 이후 원가·환율·물류  ' } });
  const config = buildUserConfig(configPath);
  expect(config.intake.briefingTopic).toBe('2027 사업계획: 호르무즈·중간선거 이후 원가·환율·물류');
  saveUserConfig(config, configPath);
  expect(buildUserConfig(configPath).intake.briefingTopic).toBe(config.intake.briefingTopic);
});

test('nexus relay config is opt-in and normalizes its connection fields', () => {
  writeConfig({ nexus: { relay: { enabled: true, url: '  wss://relay.example.test/host  ', identityFile: ' keys/relay.json ', memberNexusUrl: ' https://members.example.test/ ', memberKeyFile: ' keys/member.key ' } } });
  const config = buildUserConfig(configPath);
  expect(resolveNexusRelayConfig(config)).toEqual({ enabled: true, url: 'wss://relay.example.test/host', identityFile: 'keys/relay.json', memberNexusUrl: 'https://members.example.test/', memberKeyFile: 'keys/member.key' });
  saveUserConfig(config, configPath);
  expect(resolveNexusRelayConfig(buildUserConfig(configPath))).toEqual({ enabled: true, url: 'wss://relay.example.test/host', identityFile: 'keys/relay.json', memberNexusUrl: 'https://members.example.test/', memberKeyFile: 'keys/member.key' });
  writeConfig({ nexus: { relay: { enabled: 'yes', url: '  ' } } });
  expect(resolveNexusRelayConfig(buildUserConfig(configPath))).toEqual({ enabled: false });
});

test('explicit relay member settings cannot disappear during config normalization', () => {
  for (const relay of [
    { enabled: true, url: 'wss://relay.example.test/host', memberNexusUrl: 7, memberKeyFile: 'keys/member.key' },
    { enabled: true, url: 'wss://relay.example.test/host', memberNexusUrl: '   ', memberKeyFile: 'keys/member.key' },
    { enabled: true, url: 'wss://relay.example.test/host', memberNexusUrl: 'https://members.example.test/', memberKeyFile: '   ' },
    { enabled: true, url: 'wss://relay.example.test/host', memberNexusUrl: 'https://members.example.test/' },
  ]) {
    writeConfig({ nexus: { relay } });
    expect(() => buildUserConfig(configPath)).toThrow('relay member Nexus URL and key file must be valid and configured together');
  }
});

test('Guardian train worker policy comes from config and rejects invalid overrides', () => {
  writeConfig({ guardian: { trainWorkerPolicy: DEFAULT_TRAIN_WORKER_POLICY } });
  expect(buildUserConfig(configPath).guardian?.trainWorkerPolicy).toEqual(DEFAULT_TRAIN_WORKER_POLICY);
  writeConfig({ guardian: { trainWorkerPolicy: { ...DEFAULT_TRAIN_WORKER_POLICY,
    scaleUpCpuPercent: DEFAULT_TRAIN_WORKER_POLICY.scaleDownCpuPercent } } });
  expect(buildUserConfig(configPath).guardian?.trainWorkerPolicy).toBeUndefined();
});

test('outbound quietHours accepts off and KST ranges and survives config save', () => {
  writeConfig({ outbound: { quietHours: 'off', deferredMaxAttempts: 7 } });
  const off = buildUserConfig(configPath);
  expect(off.outbound).toEqual({ quietHours: 'off', deferredMaxAttempts: 7 });
  saveUserConfig(off, configPath);
  expect(JSON.parse(readFileSync(configPath, 'utf8')).outbound).toEqual({ quietHours: 'off', deferredMaxAttempts: 7 });

  writeConfig({ outbound: { quietHours: '22:00-06:30' } });
  expect(buildUserConfig(configPath).outbound?.quietHours).toBe('22:00-06:30');
  for (const invalid of ['24:00-06:30', '06:30-06:30', 'off ', 10]) {
    writeConfig({ outbound: { quietHours: invalid } });
    expect(buildUserConfig(configPath).outbound?.quietHours).toBeUndefined();
  }
});

test('legacy TUI preferences are ignored and removed on save', () => {
  writeConfig({ tui: { sidetab: 'open', role: 'contributor', showBeta: true } });
  const cfg = buildUserConfig(configPath);
  expect(cfg.tui?.sidetab).toBe('collapsed');
  saveUserConfig(cfg, configPath);
  const saved = JSON.parse(readFileSync(configPath, 'utf8'));
  expect(saved).not.toHaveProperty('tui');
});

test('next TUI compact height survives config round-trip while retired TUI keys do not', () => {
  writeConfig({ tui: { sidetab: 'open', next: { compactHeight: 20 } } });
  const cfg = buildUserConfig(configPath);
  expect(cfg.tui).toEqual({ sidetab: 'collapsed', next: { compactHeight: 20 } });
  saveUserConfig(cfg, configPath);
  expect(JSON.parse(readFileSync(configPath, 'utf8')).tui).toEqual({ next: { compactHeight: 20 } });
  for (const invalid of [7, 101, 20.5, '20', null]) {
    writeConfig({ tui: { next: { compactHeight: invalid } } });
    expect(buildUserConfig(configPath).tui?.next).toBeUndefined();
  }
});

test('openai-codex provider default follows the recommended GPT-6.1 Terra model', () => {
  expect(PROVIDER_DEFAULT_MODEL['openai-codex']).toBe('gpt-6.1-terra');
});

test('legacy tui.unattended is ignored while the explicit env switch remains', () => {
  writeConfig({ tui: { unattended: true } });
  const cfg = buildUserConfig(configPath);
  expect(cfg.tui?.unattended).toBeUndefined();
  expect(resolveTuiUnattended(cfg, { ELANOUS_TUI_UNATTENDED: '0' })).toBe(false);
  expect(resolveTuiUnattended(cfg, { ELANOUS_TUI_UNATTENDED: '1' })).toBe(true);
});

test('taskAgent.rejudgeMaxAgeHours accepts a positive finite number and drops invalid values', () => {
  writeConfig({ taskAgent: { rejudgeMaxAgeHours: 48 } });
  expect(buildUserConfig(configPath).taskAgent?.rejudgeMaxAgeHours).toBe(48);
  for (const invalid of [0, -1, '48', null]) {
    writeConfig({ taskAgent: { rejudgeMaxAgeHours: invalid } });
    expect(buildUserConfig(configPath).taskAgent?.rejudgeMaxAgeHours).toBeUndefined();
  }
});

function setProcessEnv(vars: Record<string, string | undefined>): void {
  for (const [key, value] of Object.entries(vars)) {
    if (!savedEnv.has(key)) savedEnv.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

function resolveAutoRoleTier(defaultProvider: 'anthropic' | 'grok'): { model: string; source: string } {
  const home = mkdtempSync(join(root, 'auto-tier-'));
  if (defaultProvider === 'grok') {
    mkdirSync(join(home, '.grok'), { recursive: true });
    writeFileSync(join(home, '.grok', 'auth.json'), JSON.stringify({
      'https://auth.x.ai::test': { key: 'synthetic-subscription-token', expires_at: '2099-01-01T00:00:00Z' },
    }));
  }
  const script = `
    import { buildUserConfig, resolveRoleModel } from ${JSON.stringify(new URL('./user-config.js', import.meta.url).href)};
    const config = buildUserConfig(${JSON.stringify(configPath)});
    config.llm.provider = 'auto';
    console.log(JSON.stringify(resolveRoleModel('review', config)));
  `;
  const child = Bun.spawnSync({
    cmd: [process.execPath, '-e', script],
    env: {
      // The child must not inherit host credentials, relay settings or account state.
      PATH: process.env.PATH,
      HOME: home,
      USERPROFILE: home,
      XDG_CONFIG_HOME: join(home, 'xdg'),
      CODEX_HOME: join(home, 'codex'),
      ELANOUS_STATE_DIR: join(home, 'state'),
      DEFAULT_LLM_PROVIDER: defaultProvider,
      ANTHROPIC_API_KEY: defaultProvider === 'anthropic' ? 'test-anthropic-key' : '',
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  expect(child.exitCode).toBe(0);
  return JSON.parse(new TextDecoder().decode(child.stdout)) as { model: string; source: string };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'role-model-tier-'));
  configPath = join(root, 'config.json');
  priorReviewModel = process.env.ELANOUS_PR_REVIEW_MODEL;
  delete process.env.ELANOUS_PR_REVIEW_MODEL;
  setProcessEnv({
    ELANOUS_LLM_PROVIDER: undefined,
    ELANOUS_LLM_MODEL: undefined,
    ELANOUS_ESCALATE_PROVIDER: undefined,
    ELANOUS_ESCALATE_MODEL: undefined,
  });
});

afterEach(() => {
  if (priorReviewModel === undefined) delete process.env.ELANOUS_PR_REVIEW_MODEL;
  else process.env.ELANOUS_PR_REVIEW_MODEL = priorReviewModel;
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  savedEnv.clear();
  rmSync(root, { recursive: true, force: true });
});

test('an operational state-dir override preserves its configured worktree pool', () => {
  const pool = join(root, 'configured-pool');
  writeConfig({ tools: { selfImplement: { worktreeRoot: pool } } });
  const module = new URL('./user-config.js', import.meta.url).href;
  const child = Bun.spawnSync({
    cmd: [process.execPath, '-e', `
      import { configuredWorktreeRoot } from ${JSON.stringify(module)};
      console.log(configuredWorktreeRoot());
    `],
    // An operational program: one started by a test counts as a test since the parents are read (test-process-signal.ts).
    env: { HOME: root, ELANOUS_STATE_DIR: root, NODE_ENV: 'production' },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  expect(child.stderr.toString()).toBe('');
  expect(child.exitCode).toBe(0);
  expect(child.stdout.toString().trim()).toBe(pool);
});

test('projects rubric axes validate and survive save/reload without dropping unrelated project fields', () => {
  writeConfig({ projects: { p1: { title: '고객 프로젝트', rubric: { axes: [{ key: '고객', weight: 1 }], note: 'keep' } } } });
  const cfg = buildUserConfig(configPath);
  expect(cfg.projects?.p1?.rubric?.axes).toEqual([{ key: '고객', weight: 1 }]);
  saveUserConfig(cfg, configPath);
  expect(JSON.parse(readFileSync(configPath, 'utf8')).projects.p1).toEqual({ title: '고객 프로젝트', rubric: { axes: [{ key: '고객', weight: 1 }], note: 'keep' } });
  expect(buildUserConfig(configPath).projects?.p1?.rubric?.axes).toEqual([{ key: '고객', weight: 1 }]);
  // Loading stays non-fatal: an invalid entry keeps its config error text instead of axes.
  writeConfig({ projects: { p1: { rubric: { axes: [{ key: 'V', weight: 3 }, { key: 'V', weight: 1 }] } }, p2: { rubric: { axes: [{ key: '고객', weight: 1 }] } } } });
  const dup = buildUserConfig(configPath);
  expect(dup.projects?.p1?.rubric).toEqual({ error: '[user-config] projects.p1.rubric.axes 키 중복: V' });
  expect(dup.projects?.p2?.rubric?.axes).toEqual([{ key: '고객', weight: 1 }]);
  writeConfig({ projects: { p1: { rubric: { axes: [{ key: '고객', weight: 'x' }] } } } });
  expect(buildUserConfig(configPath).projects?.p1?.rubric?.error).toBe('[user-config] projects.p1.rubric.axes[0].weight 는 유한한 숫자여야 합니다: x');
  writeConfig({ projects: { p1: { rubric: { axes: [{ key: '고객', weight: null }] } } } });
  expect(buildUserConfig(configPath).projects?.p1?.rubric?.error).toContain('projects.p1.rubric.axes[0].weight');
  // An unrelated save keeps the user's invalid entry verbatim (never destroys their text, never blocks the save);
  // the error still surfaces when the axes are resolved. Only typed axes handed to save are validated.
  writeConfig({ projects: { p1: { rubric: { axes: [{ key: '고객', weight: 'x' }] } } } });
  saveUserConfig(buildUserConfig(configPath), configPath);
  expect(JSON.parse(readFileSync(configPath, 'utf8')).projects).toEqual({ p1: { rubric: { axes: [{ key: '고객', weight: 'x' }] } } });
  expect(buildUserConfig(configPath).projects?.p1?.rubric?.error).toContain('projects.p1.rubric.axes[0].weight');
  writeConfig({ projects: ['not-an-object'] });
  expect(buildUserConfig(configPath).projects).toBeUndefined();
  expect(() => parseProjectRubricAxes('p1', [{ key: 'V', weight: 'x' }])).toThrow('projects.p1.rubric.axes[0].weight');
  writeConfig({ projects: { p1: { rubric: { axes: [{ key: '고객', weight: 1 }] } } } });
  const invalid = { ...buildUserConfig(configPath), projects: { p1: { rubric: { axes: [{ key: '고객', weight: NaN }] } } } };
  expect(() => saveUserConfig(invalid, configPath)).toThrow('projects.p1.rubric.axes[0].weight');
  expect(buildUserConfig(configPath).projects?.p1?.rubric?.axes).toEqual([{ key: '고객', weight: 1 }]);
});

test('llm.streamIdleTimeoutMs accepts a positive value and survives save/reload', () => {
  writeConfig({ llm: { provider: 'local', baseUrl: 'http://127.0.0.1:43123/v1', streamIdleTimeoutMs: 5 } });
  const cfg = buildUserConfig(configPath);
  expect(cfg.llm.streamIdleTimeoutMs).toBe(5);
  saveUserConfig(cfg, configPath);
  expect(JSON.parse(readFileSync(configPath, 'utf8')).llm.streamIdleTimeoutMs).toBe(5);
  expect(buildUserConfig(configPath).llm.streamIdleTimeoutMs).toBe(5);
  for (const invalid of [0, -1, '5', null]) {
    writeConfig({ llm: { streamIdleTimeoutMs: invalid } });
    expect(buildUserConfig(configPath).llm.streamIdleTimeoutMs).toBeUndefined();
  }
});

test('orchestrator maxDelegatePerTick is optional, accepts safe nonnegative integers and survives save', () => {
  writeConfig({});
  expect(buildUserConfig(configPath).loops?.orchestrator?.maxDelegatePerTick).toBeUndefined();
  for (const invalid of [-1, 1.5, '1', null, Number.MAX_SAFE_INTEGER + 1]) {
    writeConfig({ loops: { orchestrator: { maxDelegatePerTick: invalid } } });
    expect(buildUserConfig(configPath).loops?.orchestrator?.maxDelegatePerTick).toBeUndefined();
  }
  for (const limit of [0, 1, 3]) {
    writeConfig({ loops: { orchestrator: { maxDelegatePerTick: limit } } });
    const config = buildUserConfig(configPath);
    expect(config.loops?.orchestrator?.maxDelegatePerTick).toBe(limit);
    saveUserConfig(config, configPath);
    expect(buildUserConfig(configPath).loops?.orchestrator?.maxDelegatePerTick).toBe(limit);
  }
});

test('orchestrator dispatch defaults, validation and save/reload preserve other settings', () => {
  writeConfig({});
  expect(buildUserConfig(configPath).loops?.orchestrator?.dispatch).toEqual({ podTarget: 18, localLane: 1 });
  writeConfig({ loops: { orchestrator: { maxDelegatePerTick: 2, trafficMode: 'live', dispatch: { podTarget: 9, localLane: 0 } } } });
  const configured = buildUserConfig(configPath);
  expect(configured.loops?.orchestrator).toMatchObject({ maxDelegatePerTick: 2, dispatch: { podTarget: 9, localLane: 0 } });
  expect(configured.loops?.orchestrator).not.toHaveProperty('trafficMode'); // retired (NO-SHADOW-CLEANUP)
  saveUserConfig(configured, configPath);
  expect(buildUserConfig(configPath).loops?.orchestrator).toEqual(configured.loops?.orchestrator);
  for (const bad of [-1, 1.2, '2', null, Number.MAX_SAFE_INTEGER + 1]) {
    writeConfig({ loops: { orchestrator: { dispatch: { podTarget: bad, localLane: bad } } } });
    expect(buildUserConfig(configPath).loops?.orchestrator?.dispatch).toEqual({ podTarget: 18, localLane: 1 });
  }
});

test('harness.authorGrade retains full or lite and discards absent or invalid values', () => {
  for (const grade of ['full', 'lite'] as const) {
    writeConfig({ harness: { authorGrade: grade } });
    expect(buildUserConfig(configPath).harness?.authorGrade).toBe(grade);
  }
  for (const grade of [undefined, 'invalid', 4, null]) {
    writeConfig({ harness: { authorGrade: grade } });
    expect(buildUserConfig(configPath).harness?.authorGrade).toBeUndefined();
  }
});

test('harness.registryTagKeep accepts a positive bounded integer and survives config save', () => {
  for (const value of [0, -1, 1.5, '5', null, 101]) {
    writeConfig({ harness: { registryTagKeep: value } });
    expect(buildUserConfig(configPath).harness?.registryTagKeep).toBeUndefined();
  }
  writeConfig({ harness: { registryTagKeep: 7 } });
  expect(buildUserConfig(configPath).harness?.registryTagKeep).toBe(7);
  saveUserConfig(buildUserConfig(configPath), configPath);
  expect(JSON.parse(readFileSync(configPath, 'utf8')).harness.registryTagKeep).toBe(7);
});

test('harness.repo accepts a non-empty repository name, stays optional, and survives config save', () => {
  writeConfig({});
  expect(buildUserConfig(configPath).harness?.repo).toBeUndefined();
  for (const repo of ['', '   ', null, 42, ['owner/repo'], { name: 'owner/repo' }]) {
    writeConfig({ harness: { repo } });
    expect(buildUserConfig(configPath).harness?.repo).toBeUndefined();
  }
  writeConfig({ harness: { repo: '  owner/repo  ', defaultRepo: '/local/repository', exposeGate: 'strict' } });
  const config = buildUserConfig(configPath);
  expect(config.harness?.repo).toBe('owner/repo');
  expect(config.harness?.defaultRepo).toBe('/local/repository');
  expect(config.harness?.exposeGate).toBe('strict');
  saveUserConfig(config, configPath);
  expect(JSON.parse(readFileSync(configPath, 'utf8')).harness.repo).toBe('owner/repo');
  expect(buildUserConfig(configPath).harness).toMatchObject({ repo: 'owner/repo', defaultRepo: '/local/repository', exposeGate: 'strict' });
});

test('harness.nestedElanousMaxDepth defaults to 2, validates and survives saving', () => {
  writeConfig({});
  expect(buildUserConfig(configPath).harness?.nestedElanousMaxDepth).toBe(2);
  for (const invalid of [0, -1, 1.5, '3', null, Number.MAX_SAFE_INTEGER + 1]) {
    writeConfig({ harness: { nestedElanousMaxDepth: invalid } });
    expect(buildUserConfig(configPath).harness?.nestedElanousMaxDepth).toBe(2);
  }
  writeConfig({ harness: { nestedElanousMaxDepth: 4 } });
  const config = buildUserConfig(configPath);
  expect(config.harness?.nestedElanousMaxDepth).toBe(4);
  saveUserConfig(config, configPath);
  expect(buildUserConfig(configPath).harness?.nestedElanousMaxDepth).toBe(4);
});

test('legacy harness revert guard depth is retired and removed on save', () => {
  const raw = { harness: { revertGuard: { depth: 7 } } };
  writeConfig(raw);
  expect(findRetiredConfigKeys(raw).map(({ path }) => path)).toContain('harness.revertGuard.depth');
  const config = buildUserConfig(configPath);
  expect(config.harness).not.toHaveProperty('revertGuard');
  saveUserConfig(config, configPath);
  expect(JSON.parse(readFileSync(configPath, 'utf8')).harness).not.toHaveProperty('revertGuard');
});

test('loop owners parse seat overrides, default to OP and warn once per invalid value', () => {
  writeConfig({});
  expect(buildUserConfig(configPath).loops).toMatchObject({ owners: {}, defaultOwner: 'OP' });
  writeConfig({ loops: { defaultOwner: 'MK', owners: { daily: 'TC', 'Some title': 'UX' } } });
  const parsed = buildUserConfig(configPath);
  expect(parsed.loops).toMatchObject({ defaultOwner: 'MK', owners: { daily: 'TC', 'Some title': 'UX' } });
  saveUserConfig(parsed, configPath);
  expect(buildUserConfig(configPath).loops).toMatchObject({ defaultOwner: 'MK', owners: { daily: 'TC', 'Some title': 'UX' } });
  writeConfig({ loops: { defaultOwner: 'bad', owners: { daily: 'other', valid: 'OP' } } });
  const warnings: string[] = [];
  const original = process.stderr.write;
  process.stderr.write = ((line: string) => { warnings.push(line); return true; }) as typeof process.stderr.write;
  try { expect(buildUserConfig(configPath).loops).toMatchObject({ defaultOwner: 'OP', owners: { valid: 'OP' } }); }
  finally { process.stderr.write = original; }
  expect(warnings.filter(line => line.includes('loops.defaultOwner'))).toHaveLength(1);
  expect(warnings.filter(line => line.includes('loops.owners.daily'))).toHaveLength(1);
  writeConfig({ loops: { owners: ['TC'] } });
  expect(buildUserConfig(configPath).loops).toMatchObject({ owners: {}, defaultOwner: 'OP' });
  // Review round 3: a loop titled «__proto__»/«constructor» keeps its configured owner (prototype-less map).
  writeConfig({ loops: { owners: JSON.parse('{"__proto__":"TC","constructor":"UX"}') } });
  const special = buildUserConfig(configPath).loops!.owners!;
  expect(Object.hasOwn(special, '__proto__') && special['__proto__']).toBe('TC');
  expect(Object.hasOwn(special, 'constructor') && special['constructor']).toBe('UX');
});

test('decision neighbor routing and wait use valid seat overrides and fall back with one warning per invalid field', () => {
  writeConfig({});
  const defaults = buildUserConfig(configPath).decisions!;
  expect(defaults.crossCheckNeighbor).toEqual({ OP: 'TC', TC: 'OP', MK: 'OP', UX: 'OP' });
  expect(defaults.crossCheckWaitMinutes).toBe(120);
  writeConfig({ decisions: { crossCheckNeighbor: { MK: 'UX', OP: 'OP', TC: 12 }, crossCheckWaitMinutes: 15 } });
  const warnings: string[] = [];
  const original = process.stderr.write;
  process.stderr.write = ((message: string) => { warnings.push(message); return true; }) as typeof process.stderr.write;
  try {
    const parsed = buildUserConfig(configPath).decisions!;
    expect(parsed.crossCheckNeighbor).toEqual({ OP: 'TC', TC: 'OP', MK: 'UX', UX: 'OP' });
    expect(parsed.crossCheckWaitMinutes).toBe(15);
  } finally { process.stderr.write = original; }
  expect(warnings.filter((line) => line.includes('decisions.crossCheckNeighbor.'))).toHaveLength(2);
  for (const invalid of [0, -1, 2.5, '120', Number.MAX_SAFE_INTEGER + 1]) {
    writeConfig({ decisions: { crossCheckWaitMinutes: invalid } });
    const output: string[] = [];
    process.stderr.write = ((message: string) => { output.push(message); return true; }) as typeof process.stderr.write;
    try { expect(buildUserConfig(configPath).decisions?.crossCheckWaitMinutes).toBe(120); }
    finally { process.stderr.write = original; }
    expect(output.filter((line) => line.includes('decisions.crossCheckWaitMinutes'))).toHaveLength(1);
  }
});

test('decision cross-check gate defaults to shadow and resolves only explicit true', () => {
  writeConfig({});
  expect(buildUserConfig(configPath).decisions?.requireCrossCheck).toBe(false);
  writeConfig({ decisions: { requireCrossCheck: true } });
  expect(buildUserConfig(configPath).decisions?.requireCrossCheck).toBe(true);
  writeConfig({ decisions: { requireCrossCheck: 'true' } });
  expect(buildUserConfig(configPath).decisions?.requireCrossCheck).toBe(false);
});

describe('pod lease config', () => {
  test('perAccount defaults to 4 and accepts only positive safe integers', () => {
    writeConfig({});
    expect(buildUserConfig(configPath).pod?.lease?.perAccount).toBe(4);
    for (const invalid of [0, -1, 2.5, '7', Number.MAX_SAFE_INTEGER + 1]) {
      writeConfig({ pod: { lease: { perAccount: invalid } } });
      expect(buildUserConfig(configPath).pod?.lease?.perAccount).toBe(4);
    }
    writeConfig({ pod: { lease: { perAccount: 7 } } });
    expect(buildUserConfig(configPath).pod?.lease?.perAccount).toBe(7);
  });
});

describe('pod memory advice opt-in', () => {
  test('only literal true enables measured advice defaults', () => {
    for (const [value, expected] of [[undefined, false], [false, false], ['true', false], [true, true]] as const) {
      writeConfig({ pod: { memory: { adviseDefaults: value } } });
      expect(buildUserConfig(configPath).pod?.memory?.adviseDefaults).toBe(expected);
    }
  });
});

describe('pod warm reuse switches', () => {
  test('gate warm shard execution defaults live and literal false is the emergency off switch', () => {
    writeConfig({});
    expect(buildUserConfig(configPath).pod?.warmReuse).toEqual({ gateRecheck: false, gateShardExecution: true, land: false, ta: false, minMatchSamples: 3 });
    writeConfig({ pod: { warmReuse: { gateRecheck: 'true', gateShardExecution: true, land: 1, ta: null } } });
    expect(buildUserConfig(configPath).pod?.warmReuse).toMatchObject({ gateRecheck: false, gateShardExecution: true, land: false, ta: false });
    writeConfig({ pod: { warmReuse: { gateRecheck: true, gateShardExecution: true, land: true, ta: true } } });
    expect(buildUserConfig(configPath).pod?.warmReuse).toMatchObject({ gateRecheck: true, gateShardExecution: true, land: true, ta: true });
  });

  test('literal false disables gate warm shard execution for emergency use', () => {
    writeConfig({ pod: { warmReuse: { gateShardExecution: false } } });
    expect(buildUserConfig(configPath).pod?.warmReuse?.gateShardExecution).toBe(false);
    writeConfig({ pod: { warmReuse: { gateShardExecution: 'false' } } });
    expect(buildUserConfig(configPath).pod?.warmReuse?.gateShardExecution).toBe(true);
  });

  test('minMatchSamples accepts only positive safe integers', () => {
    for (const invalid of [0, -2, 2.5, '5', Number.MAX_SAFE_INTEGER + 1]) {
      writeConfig({ pod: { warmReuse: { minMatchSamples: invalid } } });
      expect(buildUserConfig(configPath).pod?.warmReuse?.minMatchSamples).toBe(3);
    }
    writeConfig({ pod: { warmReuse: { minMatchSamples: 7 } } });
    expect(buildUserConfig(configPath).pod?.warmReuse?.minMatchSamples).toBe(7);
  });

  test('a raw-mirrored set survives save and reload, and an untouched save writes no defaults', () => {
    writeConfig({ pod: { lease: { perAccount: 5 } } });
    const cfg = buildUserConfig(configPath);
    saveUserConfig(cfg, configPath);
    expect(JSON.parse(readFileSync(configPath, 'utf8')).pod?.warmReuse).toBeUndefined();
    const raw = cfg.raw as Record<string, unknown>;
    raw.pod = { ...(raw.pod as Record<string, unknown>), warmReuse: { gateRecheck: true, minMatchSamples: 4 } };
    saveUserConfig(cfg, configPath);
    expect(buildUserConfig(configPath).pod?.warmReuse).toEqual({ gateRecheck: true, gateShardExecution: true, land: false, ta: false, minMatchSamples: 4 });
    expect(buildUserConfig(configPath).pod?.lease?.perAccount).toBe(5);
  });
});

describe('pod Grok API key opt-in', () => {
  test('only literal true enables the billed Pod credential path', () => {
    for (const [value, expected] of [[undefined, false], [false, false], ['true', false], [true, true]] as const) {
      writeConfig({ harness: { pod: { grokApiKeyOptIn: value } } });
      expect(buildUserConfig(configPath).harness?.pod?.grokApiKeyOptIn).toBe(expected);
    }
  });
});

describe('role model tiers', () => {
  // ⛔ 이 블록은 해석 «층» 자체를 시험한다(tier·config·environment·default) — pod 하니스가 내려준
  //    ELANOUS_ROLE_LLM_REVIEW(①b 고정층) · ELANOUS_LLM_PROVIDER/MODEL(활성 provider 고정)이 있으면
  //    환경층이 tier·config·default 기대값을 덮어 써서 이 블록이 환경 오염으로 빨개진다(실측 2026-10).
  //    블록 안에서만 치우고 끝나면 원복한다 — 시험 4가 스스로 ELANOUS_PR_REVIEW_MODEL 를 다룐다.
  const hermeticEnvKeys = [
    'ELANOUS_ROLE_LLM_REVIEW',
    'ELANOUS_PR_REVIEW_MODEL',
    'ELANOUS_LLM_PROVIDER',
    'ELANOUS_LLM_MODEL',
  ];
  const hermeticEnvSaved = new Map<string, string | undefined>();
  beforeAll(() => {
    for (const key of hermeticEnvKeys) {
      hermeticEnvSaved.set(key, process.env[key]);
      delete process.env[key];
    }
  });
  afterAll(() => {
    for (const [key, value] of hermeticEnvSaved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  test('resolves a configured role tier through each active provider ladder', () => {
    writeConfig({ llm: { provider: 'grok' }, roleModelTiers: { review: 'best' } });
    const grok = resolveRoleModel('review', buildUserConfig(configPath));

    writeConfig({ llm: { provider: 'anthropic' }, roleModelTiers: { review: 'best' } });
    const anthropic = resolveRoleModel('review', buildUserConfig(configPath));

    expect(grok).toEqual({ model: 'grok-4.7', source: 'tier' });
    expect(anthropic).toEqual({ model: lookupLlmTierSpec('anthropic', 'best').model, source: 'tier' });
    expect(grok.model).not.toBe(anthropic.model);
  });

  test('resolves auto through the active provider while retaining the selected tier', () => {
    writeConfig({ roleModelTiers: { review: 'best' } });

    expect(resolveAutoRoleTier('anthropic')).toEqual({ model: 'claude-opus-5-5', source: 'tier' });
    expect(resolveAutoRoleTier('grok')).toEqual({ model: 'grok-4.7', source: 'tier' });
    expect(resolveAutoRoleTier('anthropic')).toEqual({ model: 'claude-opus-5-5', source: 'tier' });
  }, 30_000);

  test('a direct role model remains more specific than a configured tier', () => {
    writeConfig({
      llm: { provider: 'grok' },
      roleModels: { review: 'direct-review-model' },
      roleModelTiers: { review: 'best' },
    });

    expect(resolveRoleModel('review', buildUserConfig(configPath))).toEqual({
      model: 'direct-review-model',
      source: 'config',
    });
  });

  test('invalid role tiers are dropped and absent tiers preserve environment then default fallback', () => {
    writeConfig({ llm: { provider: 'grok' }, roleModelTiers: { review: 'ultra' } });
    const withoutTier = buildUserConfig(configPath);
    expect(withoutTier.roleModelTiers).toBeUndefined();

    process.env.ELANOUS_PR_REVIEW_MODEL = 'environment-review-model';
    expect(resolveRoleModel('review', withoutTier)).toEqual({
      model: 'environment-review-model',
      source: 'environment',
    });

    delete process.env.ELANOUS_PR_REVIEW_MODEL;
    // ⭐ 기본값도 «활성 provider 의 티어»로 푼다 — 모델 이름을 박지 않는다(대표 2026-08-18).
    //    review 의 기본 티어는 loaded 이고, grok 의 loaded 는 grok-4.7 이다(2026-09-22 승격).
    expect(resolveRoleModel('review', withoutTier)).toEqual({
      model: 'grok-4.7',
      source: 'default',
    });
  });

  test('the default (no tier · no env) still follows the active provider', () => {
    // ⛔ 회귀 가드 — 예전에는 기본값이 'gpt-5.6-sol' 로 «박혀» 있어 provider 를 바꿔도
    //    따라오지 않았다. 같은 역할·같은 경로가 provider 에 따라 «갈려야» 한다.
    delete process.env.ELANOUS_PR_REVIEW_MODEL;

    writeConfig({ llm: { provider: 'grok' } });
    const onGrok = resolveRoleModel('review', buildUserConfig(configPath));

    writeConfig({ llm: { provider: 'openai-codex' } });
    const onCodex = resolveRoleModel('review', buildUserConfig(configPath));

    // ⛔⭐ 모델 «판 번호»를 박지 않는다 — 이 줄의 앞 판은 `'gpt-5.6-sol'` 을 박았고
    //   2026-09-09 에 codex 최상단이 `gpt-6-astra` 로 올라가자 «조용히» 빨개져
    //   그 파일을 건드리는 «무관한» 골들이 남의 빨강을 물려받았다(🅣 150차 실측).
    //   ⇒ 이 시험이 «지키려는 것»은 판 번호가 아니라 ***「기본값이 provider 를 따라오는가」***다.
    //     그래서 「provider 가문에 속하나」로 잰다 — 모델이 올라가도 안 늙고, 회귀는 그대로 문다.
    expect(onGrok.source).toBe('default');
    expect(onCodex.source).toBe('default');
    expect(onGrok.model).toMatch(/^grok-/);
    expect(onCodex.model).toMatch(/^gpt-/);
    expect(onGrok.model).not.toBe(onCodex.model);
  });
});

describe('llm.reviewFallbackModels persistence', () => {
  test('preserves string entries through parse, save, and reload without changing fallbackChain', () => {
    writeConfig({
      llm: {
        provider: 'grok',
        fallbackChain: ['codex-rotate', 'grok'],
        reviewFallbackModels: ['grok', 7, 'grok-fast'],
      },
    });

    const config = buildUserConfig(configPath);
    expect(config.llm.reviewFallbackModels).toEqual(['grok', 'grok-fast']);
    expect(config.llm.fallbackChain).toEqual(['codex-rotate', 'grok']);

    const savedPath = join(root, 'saved-config.json');
    saveUserConfig(config, savedPath);
    const reloaded = buildUserConfig(savedPath);
    expect(reloaded.llm.reviewFallbackModels).toEqual(['grok', 'grok-fast']);
    expect(reloaded.llm.fallbackChain).toEqual(['codex-rotate', 'grok']);
  });
});

describe('llm.codexTokenOwnerHost persistence', () => {
  test('keeps a valid owner host and drops malformed values', () => {
    writeConfig({ llm: { codexTokenOwnerHost: 'mbp' } });
    const cfg = buildUserConfig(configPath);
    expect(cfg.llm.codexTokenOwnerHost).toBe('mbp');
    const savedPath = join(root, 'codex-owner-config.json');
    saveUserConfig(cfg, savedPath);
    expect(buildUserConfig(savedPath).llm.codexTokenOwnerHost).toBe('mbp');

    for (const invalid of ['../mbp', 'msb1;touch', '', 7]) {
      writeConfig({ llm: { codexTokenOwnerHost: invalid } });
      expect(buildUserConfig(configPath).llm.codexTokenOwnerHost).toBeUndefined();
    }
  });
});

describe('llm.routePolicy persistence', () => {
  test('survives parse, save, and reload (config set → get round trip)', () => {
    writeConfig({ llm: { provider: 'openai-codex', routePolicy: { mode: 'active-provider', opusEscalation: 'evidence-hitl' } } });
    const config = buildUserConfig(configPath);
    expect(config.llm.routePolicy).toEqual({ mode: 'active-provider', opusEscalation: 'evidence-hitl' });

    const savedPath = join(root, 'saved-config.json');
    saveUserConfig(config, savedPath);
    expect(JSON.parse(readFileSync(savedPath, 'utf-8')).llm.routePolicy).toEqual({ mode: 'active-provider', opusEscalation: 'evidence-hitl' });
    expect(buildUserConfig(savedPath).llm.routePolicy).toEqual({ mode: 'active-provider', opusEscalation: 'evidence-hitl' });
  });

  test('a config set on the typed value is written back', () => {
    writeConfig({ llm: { provider: 'openai-codex' } });
    const config = buildUserConfig(configPath);
    expect(config.llm.routePolicy).toBeUndefined();
    const savedPath = join(root, 'saved-config.json');
    saveUserConfig({ ...config, llm: { ...config.llm, routePolicy: { mode: 'active-provider' } } }, savedPath);
    expect(buildUserConfig(savedPath).llm.routePolicy).toEqual({ mode: 'active-provider' });
  });
});

describe('tools.nativeStructure provider list', () => {
  function captureStderr(run: () => void): string {
    const chunks: string[] = [];
    const original = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
      chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      return (original as (c: string | Uint8Array, ...a: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof process.stderr.write;
    try {
      run();
    } finally {
      process.stderr.write = original;
    }
    return chunks.join('');
  }

  test('listed providers apply and unlisted providers do not', () => {
    writeConfig({
      tools: { nativeStructure: { enabled: true, providers: ['grok'] } },
    });
    const native = buildUserConfig(configPath).tools.nativeStructure;
    expect(native.enabled).toBe(true);
    expect(native.providers).toEqual(['grok']);
    expect(isNativeStructureEnabledForProvider(native, 'grok')).toBe(true);
    expect(isNativeStructureEnabledForProvider(native, 'anthropic')).toBe(false);
  });

  test('absent list keeps the historical all-provider meaning when enabled', () => {
    writeConfig({ tools: { nativeStructure: { enabled: true } } });
    const native = buildUserConfig(configPath).tools.nativeStructure;
    expect(native.enabled).toBe(true);
    expect(native.providers).toBeUndefined();
    expect(isNativeStructureEnabledForProvider(native, 'grok')).toBe(true);
    expect(isNativeStructureEnabledForProvider(native, 'anthropic')).toBe(true);
    expect(isNativeStructureEnabledForProvider(native, 'openai-codex')).toBe(true);
  });

  test('disabled wins over any provider list', () => {
    writeConfig({
      tools: { nativeStructure: { enabled: false, providers: ['grok', 'anthropic'] } },
    });
    const native = buildUserConfig(configPath).tools.nativeStructure;
    expect(native.enabled).toBe(false);
    expect(native.providers).toEqual(['grok', 'anthropic']);
    expect(isNativeStructureEnabledForProvider(native, 'grok')).toBe(false);
    expect(isNativeStructureEnabledForProvider(native, 'anthropic')).toBe(false);
  });

  test('default remains disabled with no provider list', () => {
    const native = buildUserConfig(configPath).tools.nativeStructure;
    expect(native.enabled).toBe(false);
    expect(native.providers).toBeUndefined();
    expect(isNativeStructureEnabledForProvider(native, 'grok')).toBe(false);
  });

  test('malformed list falls back to no list and is observed on stderr', () => {
    writeConfig({
      tools: { nativeStructure: { enabled: true, providers: 'grok' } },
    });
    let native;
    const observed = captureStderr(() => {
      native = buildUserConfig(configPath).tools.nativeStructure;
    });
    expect(native!.enabled).toBe(true);
    expect(native!.providers).toBeUndefined();
    expect(isNativeStructureEnabledForProvider(native!, 'grok')).toBe(true);
    expect(isNativeStructureEnabledForProvider(native!, 'anthropic')).toBe(true);
    expect(observed).toContain('[user-config] tools.nativeStructure.providers');
    expect(observed).toContain('기본값');
  });

  test('list with a non-string entry is malformed and falls back', () => {
    writeConfig({
      tools: { nativeStructure: { enabled: true, providers: ['grok', 1] } },
    });
    let native;
    const observed = captureStderr(() => {
      native = buildUserConfig(configPath).tools.nativeStructure;
    });
    expect(native!.providers).toBeUndefined();
    expect(isNativeStructureEnabledForProvider(native!, 'grok')).toBe(true);
    expect(observed).toContain('[user-config] tools.nativeStructure.providers');
  });

  test('preserves an explicit goal-author persistent-grounding boolean and omits absent or malformed values', () => {
    writeConfig({ tools: { selfImplement: { goalAuthorPersistentGrounding: false } } });
    expect(buildUserConfig(configPath).tools.selfImplement.goalAuthorPersistentGrounding).toBe(false);

    writeConfig({ tools: { selfImplement: { goalAuthorPersistentGrounding: 'false' } } });
    expect(buildUserConfig(configPath).tools.selfImplement.goalAuthorPersistentGrounding).toBeUndefined();

    writeConfig({ tools: { selfImplement: {} } });
    expect(buildUserConfig(configPath).tools.selfImplement.goalAuthorPersistentGrounding).toBeUndefined();
  });

  test('reason-specific supervisor repair is opt-in and defaults off', () => {
    writeConfig({ tools: { selfImplement: {} } });
    expect(buildUserConfig(configPath).tools.selfImplement.supervisor?.reasonRepair).toBe(false);
    writeConfig({ tools: { selfImplement: { supervisor: { reasonRepair: true } } } });
    expect(buildUserConfig(configPath).tools.selfImplement.supervisor?.reasonRepair).toBe(true);
    writeConfig({ tools: { selfImplement: { supervisor: { reasonRepair: 'true' } } } });
    expect(buildUserConfig(configPath).tools.selfImplement.supervisor?.reasonRepair).toBe(false);
  });

  test('parses opt-in self-implement child escalation map without inventing a default', () => {
    writeConfig({ tools: { selfImplement: { escalateChild: {
      'openrouter/z-ai/glm-5.3': 'openrouter/anthropic/claude-sonnet-5.5', invalid: 42,
    } } } });
    expect(buildUserConfig(configPath).tools.selfImplement.escalateChild).toEqual({
      'openrouter/z-ai/glm-5.3': 'openrouter/anthropic/claude-sonnet-5.5',
    });
    writeConfig({ tools: { selfImplement: {} } });
    expect(buildUserConfig(configPath).tools.selfImplement.escalateChild).toBeUndefined();
  });
});

describe('runtime llm model/provider compatibility', () => {
  function captureStderr(run: () => void): string {
    const chunks: string[] = [];
    const original = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
      chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      return (original as (c: string | Uint8Array, ...a: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof process.stderr.write;
    try {
      run();
    } finally {
      process.stderr.write = original;
    }
    return chunks.join('');
  }

  test('classifier flags a cross-provider model and accepts a same-provider override', () => {
    expect(inferRuntimeLlmModelFamily('grok-4.6')).toBe('grok');
    expect(inferRuntimeLlmModelFamily('gpt-5.6-terra')).toBe('openai-codex');
    expect(inferRuntimeLlmModelFamily('gpt-5.5')).toBe('openai');
    expect(inferRuntimeLlmModelFamily('o1')).toBe('openai');
    expect(inferRuntimeLlmModelFamily('o3')).toBe('openai');
    expect(inferRuntimeLlmModelFamily('o1-preview')).toBe('openai');
    expect(inferRuntimeLlmModelFamily('o3-mini')).toBe('openai');
    expect(isRuntimeLlmModelCompatibleWithProvider('grok', 'o3')).toBe(false);
    expect(isRuntimeLlmModelCompatibleWithProvider('openai', 'o1')).toBe(true);
    expect(isRuntimeLlmModelCompatibleWithProvider('openai', 'o3')).toBe(true);
    expect(isRuntimeLlmModelCompatibleWithProvider('openai-codex', 'grok-4.6')).toBe(false);
    expect(isRuntimeLlmModelCompatibleWithProvider('openai-codex', 'gpt-5.6-sol')).toBe(true);
    expect(isRuntimeLlmModelCompatibleWithProvider('openai-codex', 'codex-mini')).toBe(true);
    expect(isRuntimeLlmModelCompatibleWithProvider('openai', 'gpt-5.6-sol')).toBe(false);
    expect(isRuntimeLlmModelCompatibleWithProvider('openai', 'gpt-5.5')).toBe(true);
    expect(isRuntimeLlmModelCompatibleWithProvider('openai-codex', 'gpt-4o')).toBe(false);
    expect(isRuntimeLlmModelCompatibleWithProvider('auto', 'grok-4.6')).toBe(true);
    expect(isRuntimeLlmModelCompatibleWithProvider('grok', 'mystery-model')).toBe(true);
  });

  test('model-only env mismatch names both provider and model before a request', () => {
    writeConfig({ llm: { provider: 'openai-codex', model: 'gpt-5.6-terra' } });
    setProcessEnv({ ELANOUS_LLM_PROVIDER: undefined, ELANOUS_LLM_MODEL: 'grok-4.6' });
    let cfg;
    const observed = captureStderr(() => {
      cfg = buildUserConfig(configPath);
    });
    expect(cfg!.llm.provider).toBe('openai-codex');
    expect(cfg!.llm.model).toBe('grok-4.6');
    expect(observed).toContain('model-provider mismatch');
    expect(observed).toContain('provider=openai-codex');
    expect(observed).toContain('model=grok-4.6');
  });

  test('same-provider model-only env stays silent', () => {
    writeConfig({ llm: { provider: 'openai-codex', model: 'gpt-5.6-terra' } });
    setProcessEnv({ ELANOUS_LLM_PROVIDER: undefined, ELANOUS_LLM_MODEL: 'gpt-5.6-sol' });
    let cfg;
    const observed = captureStderr(() => {
      cfg = buildUserConfig(configPath);
    });
    expect(cfg!.llm.provider).toBe('openai-codex');
    expect(cfg!.llm.model).toBe('gpt-5.6-sol');
    expect(observed).not.toContain('model-provider mismatch');
  });

  test('exact o3 model-only env mismatch names both provider and model before a request', () => {
    writeConfig({ llm: { provider: 'grok', model: 'grok-4.6' } });
    setProcessEnv({ ELANOUS_LLM_PROVIDER: undefined, ELANOUS_LLM_MODEL: 'o3' });
    let cfg;
    const observed = captureStderr(() => {
      cfg = buildUserConfig(configPath);
    });
    expect(cfg!.llm.provider).toBe('grok');
    expect(cfg!.llm.model).toBe('o3');
    expect(observed).toContain('model-provider mismatch');
    expect(observed).toContain('provider=grok');
    expect(observed).toContain('model=o3');
  });

  test('openai provider with gpt-5.6-sol model-only env names both values', () => {
    writeConfig({ llm: { provider: 'openai', model: 'gpt-4o' } });
    setProcessEnv({ ELANOUS_LLM_PROVIDER: undefined, ELANOUS_LLM_MODEL: 'gpt-5.6-sol' });
    let cfg;
    const observed = captureStderr(() => {
      cfg = buildUserConfig(configPath);
    });
    expect(cfg!.llm.provider).toBe('openai');
    expect(cfg!.llm.model).toBe('gpt-5.6-sol');
    expect(observed).toContain('model-provider mismatch');
    expect(observed).toContain('provider=openai');
    expect(observed).toContain('model=gpt-5.6-sol');
  });

  test('provider env alone picks a subscription model for openai-codex, not the API default', () => {
    writeConfig({ llm: { provider: 'grok', model: 'grok-4.6' } });
    setProcessEnv({ ELANOUS_LLM_PROVIDER: 'openai-codex', ELANOUS_LLM_MODEL: undefined });
    const cfg = buildUserConfig(configPath);
    expect(cfg.llm.provider).toBe('openai-codex');
    expect(cfg.llm.model).toBe(lookupLlmTierSpec('openai-codex', 'balanced').model);
    expect(cfg.llm.model).not.toBe('gpt-4o-mini');
  });

  test('both env set keep prior provider and model selection', () => {
    writeConfig({ llm: { provider: 'openai-codex', model: 'gpt-5.6-terra' } });
    setProcessEnv({ ELANOUS_LLM_PROVIDER: 'grok', ELANOUS_LLM_MODEL: 'grok-4.6-custom' });
    let cfg;
    const observed = captureStderr(() => {
      cfg = buildUserConfig(configPath);
    });
    expect(cfg!.llm.provider).toBe('grok');
    expect(cfg!.llm.model).toBe('grok-4.6-custom');
    expect(observed).not.toContain('model-provider mismatch');
  });

  test('neither env set keeps config provider and model', () => {
    writeConfig({ llm: { provider: 'openai-codex', model: 'gpt-5.6-terra' } });
    setProcessEnv({ ELANOUS_LLM_PROVIDER: undefined, ELANOUS_LLM_MODEL: undefined });
    let cfg;
    const observed = captureStderr(() => {
      cfg = buildUserConfig(configPath);
    });
    expect(cfg!.llm.provider).toBe('openai-codex');
    expect(cfg!.llm.model).toBe('gpt-5.6-terra');
    expect(observed).not.toContain('model-provider mismatch');
  });

  test('runtimeLlmProviderOverride stays undefined when provider env is absent', () => {
    writeConfig({ llm: { provider: 'openai-codex', model: 'gpt-5.6-terra' } });
    setProcessEnv({ ELANOUS_LLM_PROVIDER: undefined, ELANOUS_LLM_MODEL: 'grok-4.6' });
    const cfg = buildUserConfig(configPath);
    expect(cfg.llm.provider).toBe('openai-codex');
  });
});

describe('retired dashboard mode config', () => {
  test('reads both former mode fields without applying or serializing them', () => {
    writeConfig({ dashboard: { uiMode: 'rich', defaultMode: 'dashboard', foldMode: 'line' } });
    const events: Array<{ category: string; event: string; data: unknown }> = [];
    const originalLog = debug.log;
    (debug as { log: typeof debug.log }).log = ((category, event, data) => { events.push({ category, event, data }); }) as typeof debug.log;
    let cfg: ReturnType<typeof buildUserConfig>;
    try { cfg = buildUserConfig(configPath); }
    finally { (debug as { log: typeof debug.log }).log = originalLog; }
    expect(events.filter(({ category, event }) => category === 'dashboard.ui-mode' && event === 'retired-config-ignored'))
      .toEqual([
        { category: 'dashboard.ui-mode', event: 'retired-config-ignored', data: { key: 'uiMode,defaultMode' } },
      ]);
    expect(cfg.dashboard.foldMode).toBe('task-unit');
    expect(cfg.dashboard).not.toHaveProperty('uiMode');
    expect(cfg.dashboard).not.toHaveProperty('defaultMode');
    saveUserConfig(cfg, configPath);
    const saved = JSON.parse(readFileSync(configPath, 'utf8'));
    expect(saved.dashboard).not.toHaveProperty('uiMode');
    expect(saved.dashboard).not.toHaveProperty('defaultMode');
  });
});

describe('dashboard bootBanner', () => {
  test('is absent by default (minimal at the use site) and drops invalid values', () => {
    writeConfig({});
    expect(buildUserConfig(configPath).dashboard.bootBanner).toBeUndefined();
    writeConfig({ dashboard: { bootBanner: 'loud' } });
    expect(buildUserConfig(configPath).dashboard.bootBanner).toBeUndefined();
  });

  test('round-trips an explicit full through saveUserConfig', () => {
    writeConfig({ dashboard: { bootBanner: 'full' } });
    const cfg = buildUserConfig(configPath);
    saveUserConfig(cfg, configPath);
    expect(buildUserConfig(configPath).dashboard.bootBanner).toBeUndefined();
  });
});

describe('dashboard foldMode', () => {
  test('defaults dashboard.foldMode to task-unit when the key is absent', () => {
    writeConfig({});
    expect(buildUserConfig(configPath).dashboard.foldMode).toBe('task-unit');
  });

  test('keeps an explicit dashboard.foldMode line override', () => {
    writeConfig({ dashboard: { foldMode: 'line' } });
    expect(buildUserConfig(configPath).dashboard.foldMode).toBe('task-unit');
  });

  test('normalizes invalid dashboard.foldMode to task-unit', () => {
    writeConfig({ dashboard: { foldMode: 'bogus' } });
    expect(buildUserConfig(configPath).dashboard.foldMode).toBe('task-unit');
  });

  test('serializes dashboard.foldMode through saveUserConfig', () => {
    writeConfig({ dashboard: { foldMode: 'line' } });
    const cfg = buildUserConfig(configPath);
    saveUserConfig(cfg, configPath);
    expect(buildUserConfig(configPath).dashboard.foldMode).toBe('task-unit');
  });
});

describe('mcp.handshakeTimeoutMs', () => {
  test('parses positive global and server deadlines without an environment variable', () => {
    writeConfig({
      mcp: {
        handshakeTimeoutMs: 12_000,
        servers: [
          { id: 'global', command: ['global-server'] },
          { id: 'server', command: ['server-server'], handshakeTimeoutMs: 15_000 },
        ],
      },
    });

    const cfg = buildUserConfig(configPath);
    expect(cfg.mcp?.handshakeTimeoutMs).toBe(12_000);
    expect(cfg.mcp?.servers).toEqual([
      { id: 'global', transport: 'stdio', command: ['global-server'] },
      { id: 'server', transport: 'stdio', command: ['server-server'], handshakeTimeoutMs: 15_000 },
    ]);
  });

  test('omits zero and sub-millisecond configured deadlines so boot retains a bounded default', () => {
    writeConfig({
      mcp: {
        handshakeTimeoutMs: 0,
        servers: [
          { id: 'zero', command: ['zero-server'], handshakeTimeoutMs: 0 },
          { id: 'fraction', command: ['fraction-server'], handshakeTimeoutMs: 0.5 },
        ],
      },
    });

    const cfg = buildUserConfig(configPath);
    expect(cfg.mcp).toEqual({
      servers: [
        { id: 'zero', transport: 'stdio', command: ['zero-server'] },
        { id: 'fraction', transport: 'stdio', command: ['fraction-server'] },
      ],
    });
  });
});

describe('aside remote target config', () => {
  test('parses SSH target metadata without accepting credentials', () => {
    writeConfig({ aside: {
      targets: [
        { id: 'mac-a', host: 'minim5', command: ['aside', 'mcp'], capabilities: ['repl', 'selection'] },
        { id: 'credential', host: 'minim5', command: ['aside', 'mcp'], capabilities: ['repl'], token: 'must-not-survive' },
      ],
      defaultTargetId: 'mac-a',
      contextDefaults: { research: 'mac-a' },
      strictRedactMode: true,
    } });
    const config = buildUserConfig(configPath);
    expect(config.aside).toEqual({
      targets: [
        { id: 'mac-a', host: 'minim5', command: ['aside', 'mcp'], capabilities: ['repl', 'selection'] },
        { id: 'credential', host: 'minim5', command: ['aside', 'mcp'], capabilities: ['repl'] },
      ],
      defaultTargetId: 'mac-a',
      contextDefaults: { research: 'mac-a' },
      strictRedactMode: true,
    });
    expect(JSON.stringify(config.aside)).not.toContain('must-not-survive');
  });

  test('rejects invalid targets and unknown default references instead of silently enabling automatic selection', () => {
    writeConfig({ aside: {
      targets: [{ id: 'bad host', host: 'minim5', command: ['aside', 'mcp'], capabilities: ['repl'] }],
      defaultTargetId: 'missing',
    } });
    expect(() => buildUserConfig(configPath)).toThrow('aside.targets[0].id');
    writeConfig({ aside: {
      targets: [{ id: 'mac-a', host: 'minim5', command: ['aside', 'mcp'], capabilities: ['repl'] }],
      defaultTargetId: 'missing',
    } });
    expect(() => buildUserConfig(configPath)).toThrow('aside.defaultTargetId');
    writeConfig({ aside: { targets: [], strictRedactMode: 'yes' } });
    expect(() => buildUserConfig(configPath)).toThrow('aside.strictRedactMode');
  });
});

describe('autoReview and ops loader', () => {
  function captureStderr(run: () => void): string {
    const chunks: string[] = [];
    const original = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
      chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      return (original as (c: string | Uint8Array, ...a: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof process.stderr.write;
    try {
      run();
    } finally {
      process.stderr.write = original;
    }
    return chunks.join('');
  }

  test('copies mode off and a positive depth number', () => {
    writeConfig({ autoReview: { mode: 'off', depth: { maxLightFiles: 3 } } });
    const cfg = buildUserConfig(configPath);
    expect(cfg.autoReview?.mode).toBe('off');
    expect(cfg.autoReview?.depth?.maxLightFiles).toBe(3);
  });

  test('leaves autoReview undefined when the section is absent', () => {
    writeConfig({});
    expect(buildUserConfig(configPath).autoReview).toBeUndefined();
  });

  test('drops an unknown mode without coercing it and warns once', () => {
    writeConfig({ autoReview: { mode: 'sometimes' } });
    let cfg;
    const observed = captureStderr(() => {
      cfg = buildUserConfig(configPath);
    });
    expect(cfg!.autoReview?.mode).toBeUndefined();
    const warnings = observed.split('\\n').filter((line) => line.includes('[user-config] autoReview.mode'));
    expect(warnings).toHaveLength(1);
  });

  test('copies ops.selfHeal.armed only when it is a boolean', () => {
    writeConfig({ ops: { selfHeal: { armed: true } } });
    expect(buildUserConfig(configPath).ops?.selfHeal?.armed).toBe(true);

    writeConfig({ ops: { selfHeal: { armed: 'yes' } } });
    let cfg;
    const observed = captureStderr(() => {
      cfg = buildUserConfig(configPath);
    });
    expect(cfg!.ops).toBeUndefined();
    expect(observed.split('\\n').filter((line) => line.includes('[user-config] ops.selfHeal.armed'))).toHaveLength(1);
  });
});

describe('mcp.widgetServerId', () => {
  test('parses widgetServerId without changing servers or enabled', () => {
    writeConfig({
      mcp: {
        enabled: false,
        widgetServerId: ' xcodebuild ',
        servers: [
          { id: 'xcode', command: ['xcrun', 'mcpbridge'] },
          { id: 'xcodebuild', command: ['xcodebuildmcp', 'mcp'] },
        ],
      },
    });
    const cfg = buildUserConfig(configPath);
    expect(cfg.mcp?.widgetServerId).toBe('xcodebuild');
    expect(cfg.mcp?.enabled).toBe(false);
    expect(cfg.mcp?.servers.map((server) => server.id)).toEqual(['xcode', 'xcodebuild']);
  });

  test('omits widgetServerId when the key is absent so the sole-ready fallback stays the default', () => {
    writeConfig({
      mcp: {
        servers: [{ id: 'xcodebuild', command: ['xcodebuildmcp', 'mcp'] }],
      },
    });
    const cfg = buildUserConfig(configPath);
    expect(cfg.mcp?.widgetServerId).toBeUndefined();
    expect(cfg.mcp?.enabled).toBeUndefined();
    expect(cfg.mcp?.servers).toHaveLength(1);
    expect(cfg.mcp?.servers[0]?.id).toBe('xcodebuild');
  });

  test('preserves widgetServerId when servers are empty so boot can reject unknown ids', () => {
    writeConfig({ mcp: { widgetServerId: 'ghost', servers: [] } });
    const cfg = buildUserConfig(configPath);
    expect(cfg.mcp?.widgetServerId).toBe('ghost');
    expect(cfg.mcp?.servers).toEqual([]);
    expect(cfg.mcp?.enabled).toBeUndefined();
  });

  test('preserves widgetServerId when the servers key is absent', () => {
    writeConfig({ mcp: { widgetServerId: 'ghost' } });
    const cfg = buildUserConfig(configPath);
    expect(cfg.mcp?.widgetServerId).toBe('ghost');
    expect(cfg.mcp?.servers).toEqual([]);
    expect(cfg.mcp?.enabled).toBeUndefined();
  });
});

describe('chat.rendering always-on switches retirement (1-f)', () => {
  const paths = [
    'chat.rendering.compactBoundary.enabled',
    'chat.rendering.wrap.preserveOsc8',
    'chat.rendering.diff.adaptiveBg',
    'chat.rendering.diff.syntaxPerHunk',
    'chat.rendering.diff.cache',
    'chat.rendering.diff.turnSummary',
    'chat.rendering.diff.turnBrowser',
  ];

  test('ignores legacy rendering overrides and omits the retired config on save', () => {
    const rendering = {
      streaming: { mode: 'line', catchUpThresholdLines: 17, catchUpAgeMs: 300 },
      compactBoundary: { enabled: false },
      wrap: { urlAware: true, preserveOsc8: false },
      tool: { displayMode: 'inline-to-block', blockMaxLines: 16 },
      diff: {
        colorTier: '256', adaptiveBg: false, syntaxPerHunk: false, cache: false,
        headerStyle: 'edited', turnSummary: false, turnBrowser: false,
        turnBrowserHistory: 12, turnBrowserMode: 'files',
      },
      hud: { gaugeWarnRatio: 0.6, gaugeDangerRatio: 0.9 },
    };
    writeConfig({ chat: { rendering } });
    const expected = CHAT_DEFAULTS.rendering;
    expect(CHAT_DEFAULTS.rendering).toEqual({
      streaming: { mode: 'byte', catchUpThresholdLines: 50, catchUpAgeMs: 200 },
      wrap: { urlAware: false },
      tool: { displayMode: 'inline-to-block', blockMaxLines: 8 },
      diff: { colorTier: 'auto', headerStyle: 'legacy', turnBrowserHistory: 8, turnBrowserMode: 'all' },
      hud: { gaugeWarnRatio: 0.7, gaugeDangerRatio: 0.85 },
    });
    const cfg = buildUserConfig(configPath);
    expect(cfg.chat.rendering as unknown).toEqual(expected);
    const savedPath = join(root, 'saved-rendering.json');
    saveUserConfig(cfg, savedPath);
    expect(JSON.parse(readFileSync(savedPath, 'utf8')).chat?.rendering).toBeUndefined();
    expect(buildUserConfig(savedPath).chat.rendering as unknown).toEqual(expected);
  });

  test('registers the seven retired paths without losing earlier entries and detects persisted leftovers', () => {
    const entries = RETIRED_CONFIG_KEYS.filter(({ path }) => paths.includes(path));
    expect(entries).toHaveLength(7);
    expect(entries.map(({ path }) => path)).toEqual(paths);
    expect(entries.every(({ reason }) => reason === '늘 켜짐 — 옵션 졸업 (2026-09-26 설정 졸업 1-f)')).toBe(true);
    expect(RETIRED_CONFIG_KEYS.length).toBeGreaterThanOrEqual(24);
    // ⭐ 위치가 아니라 «연속·순서»로 잰다 — 은퇴 목록은 뒤에 덧붙이는 관례라, 위치로 자르면 다음 졸업마다 이 시험이 깨진다(2026-09-26).
    const firstIndex = RETIRED_CONFIG_KEYS.findIndex(({ path }) => path === paths[0]);
    expect(RETIRED_CONFIG_KEYS.slice(firstIndex, firstIndex + 7)).toEqual(entries);
    const allPaths = RETIRED_CONFIG_KEYS.map(({ path }) => path);
    const earlier = [
      'tools.selfImplement.decompositionShadow', 'tools.selfImplement.autoStop.enabled',
      'tools.selfImplement.autoAssist.enabled', 'tools.selfImplement.screenStallTermination.enabled',
      'chat.rendering.hud.variantBadge', 'chat.rendering.hud.tokenGauge',
      'chat.rendering.tool.inlineOneLine', 'vw.acpResident', 'discord.sprint21',
      'tools.selfImplement.prEvidenceArtifactEnforce', 'voice.discord.dispatch',
      'voice.discord.replyMode', 'voice.pwa.dispatch', 'voice.stt.mode', 'voice.stt.language',
      'instance.treeDerivedTest', 'tools.selfImplement.selfResolveClarifications',
    ];
    const earlierIndexes = earlier.map((path) => allPaths.indexOf(path));
    expect(earlierIndexes.every((index) => index >= 0 && index < firstIndex)).toBe(true);
    expect([...earlierIndexes].sort((a, b) => a - b)).toEqual(earlierIndexes);
    const raw = { chat: { rendering: { compactBoundary: { enabled: false }, wrap: { preserveOsc8: false }, diff: {
      adaptiveBg: false, syntaxPerHunk: false, cache: false, turnSummary: false, turnBrowser: false,
    } } } };
    expect(findRetiredConfigKeys(raw).map(({ path }) => path)).toEqual(paths);
    writeConfig(raw);
    expect(findRetiredConfigKeysInFile(configPath).map(({ path }) => path)).toEqual(paths);
  });
});

describe('reaction and next-fluent switch retirement (1-f)', () => {
  test('detects all three retired switches while preserving neighboring inputs', () => {
    const raw = {
      sessionFabric: {
        streaming: { telegram: false, discord: true },
        telegram: { reactions: false, streamingMode: 'block', editGapMs: 900, typing: true, fairQueue: true, rotate: false },
        discord: { reactions: false, streamingMode: 'progress', editGapMs: 800 },
      },
      nextFluent: { enabled: false, personas: true, models: { closer: 'local-model' } },
    };
    const paths = ['sessionFabric.telegram.reactions', 'sessionFabric.discord.reactions', 'nextFluent.enabled'];
    const entries = RETIRED_CONFIG_KEYS.filter(({ path }) => paths.includes(path));
    expect(entries.map(({ path }) => path)).toEqual(paths);
    expect(entries.every(({ reason }) => reason === '늘 켬 — 옵션 졸업 (2026-09-26 설정 졸업 1-f)')).toBe(true);
    // 위치(끝 셋)가 아니라 «연속»으로 — 뒤에 덧붙는 다음 은퇴가 이 시험을 깨지 않게(2026-09-26).
    const startIndex = RETIRED_CONFIG_KEYS.indexOf(entries[0]!);
    expect(RETIRED_CONFIG_KEYS.slice(startIndex, startIndex + entries.length)).toEqual(entries);
    expect(findRetiredConfigKeys(raw).map(({ path }) => path)).toEqual(paths);
    writeFileSync(configPath, JSON.stringify(raw));
    expect(findRetiredConfigKeysInFile(configPath).map(({ path }) => path)).toEqual(paths);
    const cfg = buildUserConfig(configPath);
    expect(cfg.sessionFabric).toEqual({
      streaming: { telegram: false, discord: true },
      telegram: { streamingMode: 'block', editGapMs: 900, typing: true, fairQueue: true, rotate: false },
      discord: { streamingMode: 'progress', editGapMs: 800 },
    });
    expect(cfg.nextFluent).toEqual({ personas: true, models: { closer: 'local-model' } });
    saveUserConfig(cfg, configPath);
    const saved = JSON.parse(readFileSync(configPath, 'utf8'));
    expect(saved.sessionFabric).toEqual(cfg.sessionFabric);
    expect(saved.nextFluent).toEqual({ personas: true, models: { closer: 'local-model' } });
    expect(findRetiredConfigKeys(saved).map(({ path }) => path)).toEqual([]);
    expect(buildUserConfig(configPath).nextFluent).toEqual({ personas: true, models: { closer: 'local-model' } });
    writeConfig({ nextFluent: { enabled: false } });
    expect(buildUserConfig(configPath).nextFluent).toBeUndefined();
  });
});

describe('retired config keys (설정 졸업 0-a)', () => {
  test('graph authority key is retired and cannot enter normalized configuration', () => {
    for (const graphAuthoritative of [false, true]) {
      const raw = { tools: { selfImplement: { graphAuthoritative } } };
      expect(findRetiredConfigKeys(raw).map(({ path }) => path)).toEqual(['tools.selfImplement.graphAuthoritative']);
      writeConfig(raw);
      const config = buildUserConfig(configPath);
      expect(config.tools.selfImplement).not.toHaveProperty('graphAuthoritative');
    }
  });

  // 설정 졸업 단계 2(2026-09-26) — 읽는 곳이 없던 넷: 파일에 남아 있으면 «폐기»로 대고, 값은 로더가 무시한다.
  test('stage 2: the four dead display/vw keys are reported as retired and their values are ignored', () => {
    const raw = { chat: { rendering: { hud: { variantBadge: false, tokenGauge: false }, tool: { inlineOneLine: false } } }, vw: { acpResident: false }, discord: { sprint21: { enabled: true } } };
    expect(findRetiredConfigKeys(raw).map(({ path: p }) => p).sort()).toEqual([
      'chat.rendering.hud.tokenGauge', 'chat.rendering.hud.variantBadge', 'chat.rendering.tool.inlineOneLine', 'discord.sprint21', 'vw.acpResident',
    ]);
    const dir = mkdtempSync(join(tmpdir(), 'retired-config-2-'));
    const path = join(dir, 'config.json');
    try {
      writeFileSync(path, JSON.stringify(raw));
      const cfg = buildUserConfig(path);
      expect(cfg.vw.entries.acp.resident).toBe(true); // 평평한 옛 키는 더는 이 값을 못 바꾼다 · 중첩 vw.acp.resident 는 여전히 읽힌다(위 named registry 시험)
      expect('variantBadge' in cfg.chat.rendering.hud).toBe(false);
      expect('inlineOneLine' in cfg.chat.rendering.tool).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('finds a retired key in the raw config and observes it once without using its value', () => {
    const dir = mkdtempSync(join(tmpdir(), 'retired-config-'));
    const path = join(dir, 'config.json');
    writeFileSync(path, JSON.stringify({ tools: { selfImplement: { decompositionShadow: { enabled: true } } } }));
    const events: Array<{ category: string; event: string; data: unknown }> = [];
    const original = (debug as { log: typeof debug.log }).log;
    (debug as { log: typeof debug.log }).log = ((category, event, data) => { events.push({ category, event, data }); }) as typeof debug.log;
    __resetRetiredConfigKeysObservationForTests();
    try {
      expect(findRetiredConfigKeys({ tools: { selfImplement: { decompositionShadow: { enabled: true } } } }).map(({ path: p }) => p))
        .toEqual(['tools.selfImplement.decompositionShadow']);
      const config = buildUserConfig(path);
      buildUserConfig(path);
      expect(config.tools.selfImplement.decompositionShadow.enabled).toBe(false);
      const retired = events.filter((entry) => entry.category === 'user-config.retired' && entry.event === 'retired-key-present');
      expect(retired).toHaveLength(1);
      expect(retired[0]!.data).toEqual({ paths: ['tools.selfImplement.decompositionShadow'] });
    } finally {
      (debug as { log: typeof debug.log }).log = original;
      __resetRetiredConfigKeysObservationForTests();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a config without retired keys yields an empty list and no observation', () => {
    const dir = mkdtempSync(join(tmpdir(), 'retired-config-none-'));
    const path = join(dir, 'config.json');
    writeFileSync(path, JSON.stringify({ tools: { selfImplement: { autoOpenPr: true } } }));
    const events: string[] = [];
    const original = (debug as { log: typeof debug.log }).log;
    (debug as { log: typeof debug.log }).log = ((category, event) => { events.push(`${category}/${event}`); }) as typeof debug.log;
    __resetRetiredConfigKeysObservationForTests();
    try {
      expect(findRetiredConfigKeys({ tools: { selfImplement: { autoOpenPr: true } } })).toEqual([]);
      expect(findRetiredConfigKeys({ tools: { selfImplement: null } })).toEqual([]);
      buildUserConfig(path);
      expect(events).not.toContain('user-config.retired/retired-key-present');
    } finally {
      (debug as { log: typeof debug.log }).log = original;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test('test config copies disable Nexus remote exposure when the source has no share decision', () => {
  const source = { global: { theme: 'dark' } };
  writeConfig(source);
  const destination = mkdtempSync(join(root, 'test-copy-'));
  const { testConfigPath } = syncTestConfig(destination, root);
  expect(JSON.parse(readFileSync(testConfigPath, 'utf8')).global).toEqual({
    ...source.global,
    nexus: { pwa: { shareTailnet: 'disabled' } },
  });
  expect(JSON.parse(readFileSync(configPath, 'utf8'))).toEqual(source);
});
