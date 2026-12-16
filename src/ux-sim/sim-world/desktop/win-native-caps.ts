import { REMAINING_NEEDS_WSL, verifyNativeCaps } from './win-caps-unlock.js';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { checkNodeLts } from '../../../cli/doctor-node-lts.js';
import { registerDoctorCommand } from '../../../cli/doctor-cli.js';
import { handleHealth, setHealthIdentityResolversForTesting } from '../../../nexus/api/health.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { detectWinNativeMode, winNativeCaps } from '../../../platform/win-native-caps.js';
import { limitedModeFromHealth, needsWsl } from '../../../ui/windows-limited-mode.js';
import type { UserConfig } from '../../../user-config/types.js';
import type { SimWorldScenario } from '../types.js';

const fixtureHeader = `max_file_bytes: 512
max_rows: 1
max_string_length: 32
max_paths_per_row: 1
version: 1
capabilities:
`;
const fixtureRow = '  - { id: fixture, status: ok, evidence: measured, scene: FIXTURE, unlock: "0.4.16" }';
const invalidPolicies = [
  {
    policy: fixtureHeader.replace('max_file_bytes: 512', 'max_file_bytes: 65536')
      + fixtureRow + '\n#' + 'x'.repeat(16384),
    error: 'max_file_bytes exceeded',
  },
  { policy: fixtureHeader + fixtureRow.replace('status: ok', 'status: bogus'), error: 'fixture: unknown status bogus' },
  { policy: fixtureHeader + fixtureRow + '\n#' + 'é'.repeat(250), error: 'max_file_bytes exceeded' },
  { policy: fixtureHeader + fixtureRow + '\n' + fixtureRow.replace('id: fixture', 'id: second'), error: 'max_rows exceeded' },
  { policy: fixtureHeader + fixtureRow.replace('measured', 'x'.repeat(33)), error: 'fixture: evidence exceeds max_string_length' },
  { policy: fixtureHeader + fixtureRow.replace(' }', ', routes: [/term, /agents] }'), error: 'fixture: routes exceeds max_paths_per_row' },
];

async function runDoctor(root: string, platform: NodeJS.Platform, options: { policy?: string; json?: boolean; wsl?: boolean } = {}) {
  const lines: string[] = [];
  const errors: string[] = [];
  let exitCode = 0;
  const program = new Command().exitOverride();
  registerDoctorCommand(program, {
    platform,
    env: {
      ...process.env, LOCALAPPDATA: root, ELANOUS_WINDOWS_LIMITED_REASONS: undefined,
      WSL_DISTRO_NAME: options.wsl ? 'Ubuntu' : undefined, ELANOUS_LANG: 'ko',
      ELANOUS_KEY_CACHE_DIR: root, TAVILY_ENV_FILE: join(root, 'absent'),
    },
    configPath: join(root, 'config.json'),
    userConfig: { registry: { discovery: { firecrawl: {} } } } as UserConfig,
    readiness: {},
    exists: () => false,
    commandExists: () => true,
    resolveNativeModuleDir: () => null,
    discoverChromeBinary: () => null,
    readFile: (path) => options.policy !== undefined && path.endsWith('desktop-win-native-caps.yaml') ? options.policy : readFileSync(path, 'utf8'),
    localLlmInventory: async () => ({ nodes: [], models: [], at: 0, cached: false, warnings: [] }),
    // Observe ordinary doctor without opening a vendor CLI or reaching the Node release index.
    probeSubscriptionBrains: async () => [],
    probeNodeLts: () => checkNodeLts({ platform, fetchIndex: async () => [], nodeVersion: () => null, hasBrew: () => false, distro: () => 'unknown' }),
    out: { log: (line) => { lines.push(line); } },
    err: { error: (line) => { errors.push(line); } },
    setExitCode: (code) => { exitCode = code; },
  });
  await program.parseAsync(['node', 'eln', 'doctor', ...(options.json === false ? [] : ['--json'])]);
  assert.deepEqual(errors, []);
  assert.equal(lines.length, 1);
  return { line: lines[0]!, exitCode };
}

function writeMarker(root: string) {
  // Fixture deliberately uses the desktop's expected path independently of the loader.
  const state = join(root, 'Elanous', 'native');
  mkdirSync(state, { recursive: true });
  const path = join(state, 'mode.json');
  writeFileSync(path, JSON.stringify({ mode: 'native', codes: ['policy'], since: '' }));
  return path;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WIN-NATIVE-CAPS',
    title: 'Ordinary doctor reports 18 capabilities only with the active native marker',
    async run(ctx) {
      const marker = writeMarker(ctx.universeRoot);
      const native = await runDoctor(ctx.universeRoot, 'win32');
      const report = JSON.parse(native.line);
      const caps = winNativeCaps();
      verifyNativeCaps(caps);
      assert.equal(report.winNativeCaps.length, 18);
      assert.deepEqual(report.winNativeCaps.map(({ id, status }: { id: string; status: string }) => [id, status]), [
        ['install', 'ok'], ['install-pwsh7', 'ok'], ['vendor-desktop-practice', 'ok'], ['daemon', 'ok'],
        ['open-project-folder', 'ok'], ['chat-ai', 'ok'], ['vault', 'ok'],
        ['terminal-workbench', 'ok'], ['script-shell', 'limited'], ['harness', 'ok'],
        ['git-worktree', 'ok'], ['remote-federation', 'ok'], ['automations', 'limited'],
        ['weave-shell', 'ok'], ['plugin-market', 'ok'], ['updates', 'ok'],
        ['browser', 'ok'], ['dynamic-app-permissions', 'ok'],
      ]);
      for (const { id, status, unlock } of caps) {
        const row = report.winNativeCaps.find((entry: { id: string }) => entry.id === id);
        assert.equal(row?.status, status, id);
        assert.equal(row?.unlock, unlock, id);
      }
      assert.match(
        (await runDoctor(ctx.universeRoot, 'win32', { json: false })).line,
        /0개 기능에 WSL 이 필요합니다/,
      );
      for (const platform of ['darwin', 'linux'] as const) {
        assert.equal('winNativeCaps' in JSON.parse((await runDoctor(ctx.universeRoot, platform)).line), false);
      }
      writeFileSync(marker, JSON.stringify({ mode: 'native', handover: 'wsl-restart' }));
      assert.equal('winNativeCaps' in JSON.parse((await runDoctor(ctx.universeRoot, 'win32')).line), false);
      rmSync(marker);
      assert.equal('winNativeCaps' in JSON.parse((await runDoctor(ctx.universeRoot, 'win32')).line), false);
      assert.equal('winNativeCaps' in JSON.parse((await runDoctor(ctx.universeRoot, 'linux', { wsl: true })).line), false);
      ctx.recorder.event('win-native-caps.doctor', { rows: report.winNativeCaps.length });
      return { ok: true };
    },
  },
  {
    id: 'WIN-NATIVE-CAPS-EDGES',
    title: 'Invalid and oversized ledgers fail doctor and close WSL gates',
    async run(ctx) {
      writeMarker(ctx.universeRoot);
      const state = createNexusState({ nexusVersion: 'test', phase: 'health' });
      const registry = new TabRegistry(state);
      const limitedMode = () => detectWinNativeMode({
        platform: 'win32', env: { ...process.env, LOCALAPPDATA: ctx.universeRoot, ELANOUS_WINDOWS_LIMITED_REASONS: undefined },
      });
      for (const { policy, error } of invalidPolicies) {
        const invalid = await runDoctor(ctx.universeRoot, 'win32', { policy });
        const report = JSON.parse(invalid.line);
        assert.equal(invalid.exitCode, 1, error);
        assert.equal(report.ok, false);
        assert.equal(report.winNativeCapsError, `desktop-win-native-caps.yaml: ${error}`);
        assert.equal('winNativeCaps' in report, false);

        setHealthIdentityResolversForTesting({ limitedMode, readCapsFile: () => policy });
        try {
          const health = await handleHealth(state, registry).json();
          assert.equal(health.ok, true);
          assert.equal(health.limitedMode.winNativeCapsError, 'unavailable');
          assert.equal(health.limitedMode.needsWslRoutes, null);
          assert.equal(needsWsl('/term', limitedModeFromHealth(health)?.needsWslRoutes), true);
          assert.equal(needsWsl('/settings', limitedModeFromHealth(health)?.needsWslRoutes), true);
        } finally {
          setHealthIdentityResolversForTesting(undefined);
        }
        ctx.recorder.event('win-native-caps.edges', { doctorExit: invalid.exitCode, error });
      }

      const oversized = invalidPolicies.find(({ error }) => error === 'max_file_bytes exceeded');
      assert.ok(oversized);
      const human = await runDoctor(ctx.universeRoot, 'win32', { policy: oversized.policy, json: false });
      assert.equal(human.exitCode, 1);
      assert.match(human.line, /Windows 네이티브 능력 원장을 읽을 수 없습니다 .*max_file_bytes exceeded/);

      const good = JSON.parse((await runDoctor(ctx.universeRoot, 'win32')).line);
      const goodNeedsWsl = good.winNativeCaps.filter(({ status }: { status: string }) => status === 'needs-wsl');
      assert.deepEqual(goodNeedsWsl.map(({ id }: { id: string }) => id), [...REMAINING_NEEDS_WSL]);
      assert.equal(
        good.winNativeCaps.every(({ evidence }: { evidence: unknown }) => typeof evidence === 'string' && evidence.trim().length > 0),
        true,
      );
      return { ok: true };
    },
  },
];
