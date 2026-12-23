import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runBootstrap, runDoctor } from '../../../cli/doctor-cli.js';
import { STATIC_TOOLS, staticToolBinDir } from '../../../cli/doctor-static-tools.js';
import { workerSetup } from '../../../../scripts/dr/golden-worker.js';
import { workerFixture } from '../../../../scripts/dr/hq-golden-bake.test-fixture.js';
import { DEFAULT_HQ_REPO_SEGMENTS, DEFAULT_SEAT_STATE_SEGMENTS } from '../../../kit/resource-facts/defaults.js';
import { loadHandSpawnPolicy } from '../../../kit/hand-spawn/policy.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const home = join(ctx.universeRoot, 'doctor-home'); mkdirSync(home, { recursive: true });
  const minimum = loadHandSpawnPolicy().codex.pinVersion;
  const parts = minimum.split('.').map(Number); parts[1] = parts[1]! + 1;
  const newer = parts.join('.');
  const bin = staticToolBinDir({}, home), external = join(home, 'external');
  mkdirSync(bin, { recursive: true }); mkdirSync(external, { recursive: true });
  const binary = (path: string, version: string) => writeFileSync(path, `#!/bin/sh\nprintf '%s\\n' 'codex-cli ${version}'\n`, { mode: 0o755 });
  binary(join(bin, 'codex'), STATIC_TOOLS.codex.version); binary(join(external, 'codex'), newer);
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, PATH: `${bin}:${external}:/usr/bin:/bin` };
  delete env.ELANOUS_INSTALL_PREFIX; delete env.XDG_DATA_HOME;
  try {
    const staged = join(home, 'staged'), seat = join(staged, ...DEFAULT_SEAT_STATE_SEGMENTS);
    mkdirSync(join(seat, 'bin'), { recursive: true }); workerFixture(seat);
    // The guest's external programs are synthetic; workerSetup and its filesystem writes are real.
    writeFileSync(join(external, 'install'), '#!/bin/sh\nshift; mkdir -p "$(dirname "$2")"; cat "$1" > "$2"; chmod 755 "$2"\n', { mode: 0o755 });
    for (const command of ['gh', 'make', 'g++', 'python3']) writeFileSync(join(external, command), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    writeFileSync(join(external, 'bun'), '#!/bin/sh\nmkdir -p node_modules\n', { mode: 0o755 });
    writeFileSync(join(external, 'sha256sum'), '#!/bin/sh\nprintf "synthetic  %s\\n" "$1"\n', { mode: 0o755 });
    const git = (...args: string[]) => execFileSync('git', args, { cwd: home, env, stdio: 'ignore' });
    git('init', '-q', '-b', 'main', 'seed');
    writeFileSync(join(home, 'seed', 'bun.lock'), 'synthetic lock\n');
    git('-C', 'seed', 'add', 'bun.lock'); git('-C', 'seed', '-c', 'user.name=Simulation', '-c', 'user.email=simulation', 'commit', '-qm', 'seed');
    const mirror = join(home, ...DEFAULT_HQ_REPO_SEGMENTS); mkdirSync(dirname(mirror), { recursive: true });
    git('clone', '-q', '--bare', 'seed', mirror);
    const page = join(home, '.local/share/elanous/current/node_modules/elanous/apps/pwa/out');
    mkdirSync(page, { recursive: true }); writeFileSync(join(page, 'index.html'), 'synthetic page');
    env.GOLDEN_BUILDER = '';
    for (let i = 0; i < 2; i++) execFileSync('bash', ['-ec', workerSetup(staged)], { cwd: home, env, encoding: 'utf8', stdio: 'pipe' });
    const version = execFileSync('codex', ['--version'], { env, encoding: 'utf8' }).trim();
    if (version !== `codex-cli ${newer}` || existsSync(join(bin, 'codex'))) return { ok: false, reason: 'image copy still shadows current codex', diff: version };
  } catch (error) { return { ok: false, reason: 'server preparation failed', diff: String((error as { stderr?: unknown }).stderr ?? error) }; }
  const readiness = { platform: 'linux' as const, distro: 'debian' as const, rgOnPath: true, ghOnPath: true,
    codexOnPath: true, nodeOnPath: true, codexNeedsNode: false, codexCodeModeHost: false, codexVersion: newer };
  const installed: string[] = [];
  const setup = runBootstrap({ home, env: { HOME: home, PATH: join(home, 'bin') }, readiness,
    installStaticTool: name => { installed.push(name); return { ok: false, detail: 'unexpected download' }; } });
  if (installed.includes('codex')) return { ok: false, reason: 'newer codex was shadowed by pinned static tool', diff: JSON.stringify({ installed, setup }) };
  const old = runDoctor({ readiness: { ...readiness, codexCodeModeHost: true, codexVersion: '0.0.0' } });
  const row = old.readiness?.items.find(item => item.id === 'harness-tools');
  if (!row || row.status !== 'manual' || !row.evidence.includes(minimum)) return { ok: false, reason: 'old codex not reported', diff: JSON.stringify(row) };
  ctx.recorder.event('codex-shadow', { minimum, installed, status: row.status });
  return { ok: true };
}
export const simWorldScenarios: SimWorldScenario[] = [{ id: 'CODEX-SHADOWED-BY-OLD-IMAGE-COPY', title: 'A newer Codex remains selected and an old one is reported', run }];
