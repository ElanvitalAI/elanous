import type { SpawnSyncOptions } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { catalogModelId } from '../../../kit/resource-facts/llm-catalog.js';
import { identityEnv } from '../../../agent/identity-env.js';
import { applyLlmModeFlagFromArgv } from '../../../cli/llm-mode-flag.js';
import { applyCliUniverseFlags } from '../../../cli/universe-flags.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const mirrorRelativePath = 'remote-parent-credentials/cli-mirror/auth.json';
const coreId = 'CAPSULE-CHILD-CODEX-RESOLVE';
const edgeId = 'CAPSULE-CHILD-CODEX-RESOLVE-EDGES';
const eventId = 'CAPSULE-CHILD-CODEX-RESOLVE-EVENT';
const model = () => catalogModelId('tier.balanced');

function fixture(home: string) {
  const capsule = join(home, 'capsule', '.elanous-test');
  const prod = join(home, '.elanous');
  const mirror = join(prod, mirrorRelativePath);
  const fallback = join(prod, 'auth.json');
  mkdirSync(capsule, { recursive: true });
  mkdirSync(dirname(mirror), { recursive: true });
  const auth = (expiresAt: number) => ({ authMode: 'chatgpt', accountUuid: 'fixture-account', codexHome: join(home, 'fixture-codex-home'), tokens: {
    accessToken: 'fixture-access', refreshToken: '', refresh_token: '', expiresAt,
  } });
  // One day on either side of the fixture clock keeps both samples outside the refresh window.
  const day = 24 * 60 * 60 * 1000;
  writeFileSync(mirror, JSON.stringify({ version: 1, providers: { 'openai-codex': auth(Date.now() + day), 'openai-codex:team': auth(Date.now() + day) } }));
  writeFileSync(fallback, JSON.stringify({ version: 1, providers: {
    'openai-codex': { ...auth(Date.now() - day), codexHome: join(home, 'removed-home') },
    'openai-codex:team': auth(Date.now() + day),
  } }));
  return { capsule, prod, mirror, fallback, auth, day };
}

function check(condition: unknown, name: string): asserts condition {
  if (!condition) throw new Error(name);
}

/** Run inside a process whose home is the fixture, so no auth probe can reach the real host. */
async function runResolverScene(id: string) {
  const { debug } = await import('../../../debug/log.js');
  debug.setFileEnabled(false);
  const { setElanousConfigDir } = await import('../../../elanous-config-dir.js');
  const { codexOAuthAvailable } = await import('../../../llm.js');
  const { codexOwnerMirrorAuthPath, codexAccountReadStorePath } = await import('../../../oauth/codex-owner-mirror.js');
  const { readCodexOwnerMirrorForRun } = await import('../../../oauth/codex.js');
  const { defaultSeams } = await import('../../../self-implement/seams.js');
  const { capsule, prod, mirror, fallback, auth, day } = fixture(process.env.HOME!);
  const originalMirror = readFileSync(mirror, 'utf8');
  const originalFallback = readFileSync(fallback, 'utf8');
  setElanousConfigDir(capsule);
  if (id === coreId || id === eventId) {
    let accepted = false;
    const seams = defaultSeams({ configDir: capsule, stateDir: capsule, ptyAvailable: () => false,
      spawnSync: ((_command: string, argv: string[], options: SpawnSyncOptions) => {
        // Substitute the process boundary and brain response. The scope, account
        // discovery and credential consumption below are the production functions.
        const priorArgv = process.argv;
        try {
          const childEnv = options.env!;
          const identity = identityEnv(childEnv);
          check(identity.ELANOUS_STATE_DIR === capsule && identity.ELANOUS_STATE_DIR_SOURCE === 'derived',
            'implement child did not receive capsule provenance');
          process.argv = [process.execPath, ...argv];
          Object.assign(process.env, childEnv);
          applyCliUniverseFlags();
          check(process.argv[2] === 'dev' && process.argv[3] === '--implement', 'implement child argv');
          if (id === eventId) {
            // Substitute only the command, retaining the implement child's tree entry, root and env.
            const cwd = typeof options.cwd === 'string' || options.cwd === undefined
              ? options.cwd : fileURLToPath(options.cwd);
            const probeAuth = () => {
              const probe = Bun.spawnSync([process.execPath, argv[0]!, '--config-dir', capsule, 'provider'], {
                cwd, env: childEnv,
              });
              check(probe.exitCode === 0, `provider exited with ${probe.exitCode}`);
              return probe.stdout.toString().match(/^\s*auth\s*:\s*(.+)$/m)?.[1] ?? '';
            };
            rmSync(mirror);
            const before = probeAuth();
            writeFileSync(mirror, originalMirror);
            const after = probeAuth();
            const source = codexOwnerMirrorAuthPath() === mirror ? 'host-root' : 'state-root';
            check(before.startsWith('not configured'), 'provider did not report missing auth without the mirror');
            check(after.startsWith('OAuth'), 'provider did not report OAuth with the mirror');
            console.log(`auth = not configured → OAuth · source = ${source}`);
            check(source === 'host-root', 'provider probe did not select host mirror');
          }
          check(codexOwnerMirrorAuthPath() === mirror, 'implement child host mirror path');
          check(codexOAuthAvailable(), 'openai-codex configured');
          check(readCodexOwnerMirrorForRun().storePath === mirror, 'implement child consumed host mirror');
          // The harness records its lifecycle, and tree CLI boot records its identity and launch.
          const expectedEntries = id === eventId
            ? ['cli-spawn', 'context-bus', 'identity.json', 'resource-facts', 'surface_events.db']
            : ['context-bus', 'resource-facts', 'surface_events.db'];
          const actualEntries = readdirSync(capsule).sort();
          check(JSON.stringify(actualEntries) === JSON.stringify(expectedEntries),
            `capsule gained an unexpected file: ${JSON.stringify(actualEntries)}`);
          accepted = true;
          return { status: 0, stdout: 'GOAL-COMPLETE', stderr: '' };
        } finally {
          process.argv = priorArgv;
        }
      }) as unknown as NonNullable<Parameters<typeof defaultSeams>[0]>['spawnSync'],
    });
    const result = await seams.implement({ cwd: dirname(capsule), feature: 'Fixture implementation', runId: id });
    check(accepted && result.terminalStatus?.reached, 'implement child completion');
    check(readFileSync(mirror, 'utf8') === originalMirror, 'host mirror changed');
    check(readFileSync(fallback, 'utf8') === originalFallback, 'host default store changed');
    return;
  }

  const localAuth = join(capsule, 'auth.json');
  process.env.ELANOUS_STATE_DIR = capsule;
  process.env.ELANOUS_STATE_DIR_SOURCE = 'derived';
  check(codexAccountReadStorePath(localAuth) === mirror, 'stale default store masked host mirror');
  for (const key of ['ELANOUS_SIM_UNIVERSE', 'ELANOUS_LLM_MODE']) {
    if (key === 'ELANOUS_SIM_UNIVERSE') process.env[key] = '1';
    else applyLlmModeFlagFromArgv(true);
    check(codexOwnerMirrorAuthPath() === join(capsule, mirrorRelativePath), 'sim/fake inspected host mirror');
    check(!codexOAuthAvailable(), 'sim/fake accepted host Codex');
    delete process.env[key];
  }
  setElanousConfigDir(prod);
  check(codexOwnerMirrorAuthPath() === mirror, 'operating root mirror path changed');
  setElanousConfigDir(capsule);
  writeFileSync(mirror, JSON.stringify({ version: 1, providers: { 'openai-codex': auth(Date.now() - day) } }));
  check(codexAccountReadStorePath(localAuth) === fallback, 'expired mirror did not preserve default-root fallback');
  rmSync(mirror);
  check(codexAccountReadStorePath(localAuth) === fallback, 'missing mirror did not preserve default-root fallback');
  writeFileSync(mirror, originalMirror);
  delete process.env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY;
  process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
  writeFileSync(localAuth, JSON.stringify({ version: 1, providers: { 'openai-codex': auth(Date.now() + day) } }));
  check(codexOwnerMirrorAuthPath() === join(capsule, mirrorRelativePath), 'owner explicit universe inspected host mirror');
  check(codexAccountReadStorePath(localAuth) === localAuth, 'owner explicit universe store changed');
}

export async function runCapsuleResolverFixture(id: string): Promise<SimWorldScenarioOutcome> {
  const home = mkdtempSync(join(tmpdir(), 'capsule-codex-resolve-'));
  try {
    const env = { HOME: home, TMPDIR: home, PATH: process.env.PATH, NODE_ENV: 'production',
      ELANOUS_HARNESS_ENTRANCE: 'fleet-child-harness', ELANOUS_REMOTE_CODEX_ACCESS_ONLY: '1',
      ELANOUS_CODEX_ACCOUNT: 'team', ELANOUS_LLM_PROVIDER: 'openai-codex', ELANOUS_LLM_MODEL: model(),
    };
    // Start the probe in its own HOME. The probe itself invokes the production functions.
    const child = Bun.spawn([process.execPath, import.meta.path, id], { env, stdout: 'pipe', stderr: 'pipe' });
    const [exitCode, stdout, stderr] = await Promise.all([
      child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
    ]);
    check(exitCode === 0, stderr.trim() || stdout.trim() || 'fixture process failed');
    return { ok: true };
  } catch (error) {
    return { ok: false, diff: error instanceof Error ? error.message : String(error) };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

if (import.meta.main) await runResolverScene(process.argv[2]!);

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: coreId, title: 'Fleet implement reads the host Codex mirror without writing credentials', run: () => runCapsuleResolverFixture(coreId) },
  { id: edgeId, title: 'Mirror precedence, fallback and fake-universe boundaries', run: () => runCapsuleResolverFixture(edgeId) },
  { id: eventId, title: 'Tree CLI provider reports OAuth in the fleet capsule', run: () => runCapsuleResolverFixture(eventId) },
];
