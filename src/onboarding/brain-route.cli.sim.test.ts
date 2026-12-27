// DESKTOP-CODE-BRAIN-PROVIDER — the real entry points (review #45172 «run the CLI and the daemon's step, read their own output»):
// a fresh isolated config whose llm.provider is the first-run default openai-codex, no Codex login (empty CODEX_HOME), no provider
// key in the environment or key cache — today's Windows box. A key reaches the vault (`eln secret set --stdin`, what `eln ai key`
// and a code store), then:
//   · `eln setup --non-interactive` (simCli spawn) → provider-decision: ok … openrouter  (its preAction loads the same keys ⊕ route)
//   · the daemon's boot step (loadBrainKeys, then the setup check it feeds) → setupMode false
// No shadow mode: these runs, then the Windows rerun.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { simCli } from '../ux-sim/in-process-cli.js';
import { createFakeBins, type FakeBins } from '../ux-sim/fake-bin.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { _resetKeyCacheForTests } from '../config.js';
import { loadAiConnectPolicy } from './ai-connect.js';
import { checkSetupStatus, readNexusSetupMode } from '../nexus/setup-status.js';
import { nexusBrainBoot } from '../nexus/boot-vault-keys.js';
import { handleHealth } from '../nexus/api/health.js';

const ROOT = resolve(import.meta.dir, '../..');
const KEY = 'sk-or-v1-brainroutecli000000000000'; // a fake key — never sent anywhere (setup judges presence only)
// every provider key name of the policy rows is cleared for the child (a fresh PC has none)
const KEY_NAMES = [...new Set(loadAiConnectPolicy().providers.flatMap((p) => [p.keyEnv, ...p.ignoredEnv]))];

const fakeBins: FakeBins[] = [];
function box() {
  // An unsigned-in PC: `gh auth status` fails locally, without consulting the host or GitHub.
  const bins = createFakeBins({ gh: { exitCode: 1 } });
  fakeBins.push(bins);
  const t = mkdtempSync(join(tmpdir(), 'brain-route-cli-'));
  for (const d of ['home', 'cfg', 'codex', 'cache', 'state']) mkdirSync(join(t, d));
  const env: Record<string, string | undefined> = { PATH: bins.path(), HOME: join(t, 'home'), CODEX_HOME: join(t, 'codex'), ELANOUS_KEY_CACHE_DIR: join(t, 'cache'),
    ...Object.fromEntries(KEY_NAMES.map((k) => [k, undefined])) };
  writeFileSync(join(t, 'cfg', 'config.json'), JSON.stringify({ llm: { provider: 'openai-codex', model: 'gpt-5.5-codex' } }));
  writeFileSync(join(t, 'key.txt'), `${KEY}\n`);
  const cli = async (args: string[], stdinFile?: string) => {
    const r = await simCli(args, { mode: 'spawn', stateRoot: join(t, 'state'), configRoot: join(t, 'cfg'), cwd: t, env, timeoutMs: 90_000, // 출처: 내부 문서 `COMPUTE-GRANT` §9 — one CLI start on a loaded gate host
      allowPaths: [['setup'], ['secret', 'set']], ...(stdinFile ? { stdinFile } : {}) });
    return `${r.stdout}${r.stderr}`;
  };
  return { t, env, cli, config: () => JSON.parse(readFileSync(join(t, 'cfg', 'config.json'), 'utf8')) as { llm: { provider: string; model?: string } } };
}
const decisionLine = (out: string) => out.split('\n').find((l) => l.includes('provider-decision')) ?? '';

describe('DESKTOP-CODE-BRAIN-PROVIDER — real entry points', () => {
  test('`eln setup --non-interactive`: openai-codex with no route → the vault key → provider-decision ok (openrouter) · config healed', async () => {
    const b = box();
    expect(decisionLine(await b.cli(['setup', '--non-interactive']))).toContain('manual');
    expect(await b.cli(['secret', 'set', 'OPENROUTER_API_KEY', '--stdin'], join(b.t, 'key.txt'))).not.toContain(KEY);
    const after = await b.cli(['setup', '--non-interactive']);
    expect(decisionLine(after)).toContain('ok');
    expect(decisionLine(after)).toContain('openrouter');
    expect(after).not.toContain(KEY);
    expect(b.config().llm.provider).toBe('openrouter');
    expect(b.config().llm.model).toBeUndefined();
  }, 300_000); // 출처: 내부 문서 `COMPUTE-GRANT` §9 — three CLI starts on a loaded gate host

  const saved: Record<string, string | undefined> = {};
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    resetElanousConfigDir();
    _resetKeyCacheForTests();
    for (const bins of fakeBins.splice(0)) bins.cleanup();
  });

  test('the daemon boot step (loadBrainKeys → setup check): the same box leaves setup mode with no CLI judgment before it', async () => {
    const b = box();
    // this process becomes that box's daemon for one boot step: its config dir ⊕ no provider key ⊕ no Codex login
    for (const k of [...KEY_NAMES, 'HOME', 'CODEX_HOME', 'ELANOUS_KEY_CACHE_DIR']) saved[k] = process.env[k];
    for (const k of KEY_NAMES) delete process.env[k];
    process.env.HOME = join(b.t, 'home');
    process.env.CODEX_HOME = join(b.t, 'codex');
    process.env.ELANOUS_KEY_CACHE_DIR = join(b.t, 'cache');
    setElanousConfigDir(join(b.t, 'cfg'), 'flag');
    _resetKeyCacheForTests();
    // Before a key is saved, boot must still report the missing LLM despite an inherited setup flag.
    await nexusBrainBoot(process.env);
    const before = readNexusSetupMode({ ...process.env, ELANOUS_NEXUS_SETUP_MODE: '1' }, () => checkSetupStatus({ pwaBuilt: true, codexOAuthAvailable: () => false }));
    expect(before.setupMode).toBe(true);
    expect(before.setupMissing).toContain('LLM provider');
    await b.cli(['secret', 'set', 'OPENROUTER_API_KEY', '--stdin'], join(b.t, 'key.txt'));
    _resetKeyCacheForTests();
    // the daemon's own boot step (nexus/index.ts calls nexusBrainBoot), its setup read, and the /v1/health answer built from it
    const brain = await nexusBrainBoot(process.env);
    expect(brain.vault).toContain('OPENROUTER_API_KEY');
    expect(brain.healed?.provider).toBe('openrouter');
    const inheritedEnv = { ...process.env, ELANOUS_NEXUS_SETUP_MODE: '1' };
    const nexusSetup = readNexusSetupMode(inheritedEnv, () => checkSetupStatus({ pwaBuilt: true, codexOAuthAvailable: () => false }));
    expect(nexusSetup).toEqual({ setupMode: false, setupMissing: [] });
    expect(inheritedEnv.ELANOUS_NEXUS_SETUP_MODE).toBeUndefined();
    const health = await handleHealth({ nexusVersion: 'sim', phase: 'running', startedAt: Date.now() } as never, { list: () => [] } as never,
      { setup: { mode: nexusSetup.setupMode, missing: nexusSetup.setupMissing } }).json() as { setupMode?: boolean };
    expect(health.setupMode).toBeUndefined(); // /v1/health carries setupMode only in setup mode
    expect(b.config().llm.provider).toBe('openrouter');
  }, 180_000); // 출처: 내부 문서 `COMPUTE-GRANT` §9 — one CLI start on a loaded gate host

  test('the daemon calls that step before its setup check (nexus/index.ts wiring)', () => {
    const src = readFileSync(join(ROOT, 'src/nexus/index.ts'), 'utf8');
    const load = src.indexOf('nexusBrainBoot(process.env)');
    expect(load).toBeGreaterThan(0);
    expect(load).toBeLessThan(src.indexOf('readNexusSetupMode(process.env)'));
  });
});
