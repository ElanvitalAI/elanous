// SPOT-GATE-TOOLS-ZSH (P0 · 12-14 14:5x): the first spot gate hosts (Ubuntu 24.04 golden-aws) had no zsh — every pregate that ran a
// `#!/bin/zsh` script (scripts/train/test_serve_watchdog.py → train-auto-loop.sh) read FileNotFoundError, and one of the 7 spots
// refused «packages missing» while unattended-upgrades held the dpkg lock.
// Replay: the shipped guardian-spot-workers.yaml → the real catch-up offer (catchupArg) → the REAL actuator `version` step
// (scripts/res/spot-actuator.sh) with only the ssh boundary stubbed (a fake `ssh` on the actuator's PATH that models the worker):
//   C1 — the catch-up installs every interpreter a scripts/ shebang names outside the image base (zsh) · a worker where the packages
//        stay missing fails the onboarding («packages missing on <host>: …»)
//   E1 — the worker's dpkg lock is held (fresh-boot unattended-upgrades): an apt that does not wait fails · the actuator's apt waits
//        (DPkg::Lock::Timeout) and the step passes · a synthetic new shell shebang outside apt_packages is detected
//   U1 — the scene drives the actuator entry point the spot graph calls (catchupStep → spot-actuator.sh version)
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { catchupArg, loadSpotPolicy } from '../../../res-graphs/spot-workers.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
// interpreters a fresh golden-aws worker carries (bash · sh · python3 = Ubuntu base · bun = the golden image) · node/npx scripts are
// operator tools that never run on a gate host (scripts/device-real-drive.mjs · ux-sim-merge-driver.mjs · codex-quota-alert.ts)
const IMAGE_BASE = new Set(['bash', 'sh', 'python3', 'bun']);
const NOT_ON_GATE = new Set(['node', 'npx']);

/** The interpreter a shebang line runs (`#!/usr/bin/env -S x` → x) · null = no shebang. */
export function shebangInterpreter(line: string): string | null {
  const m = /^#!\s*(\S+)(?:\s+(.*))?$/u.exec(line);
  if (!m) return null;
  const words = m[1]!.endsWith('/env') ? (m[2] ?? '').split(/\s+/u).filter(w => w && !w.startsWith('-')) : [m[1]!];
  return (words[0] ?? '').split('/').pop() || null;
}
/** Interpreters a gate host must get from apt (outside the image base and the operator-only runtimes). */
export function gateInterpreters(lines: readonly string[]): string[] {
  return [...new Set(lines.map(shebangInterpreter).filter((x): x is string => !!x && !IMAGE_BASE.has(x) && !NOT_ON_GATE.has(x)))].sort();
}

function actuatorRun(home: string, mode: 'locked' | 'missing', aptPackages: readonly string[]) {
  const bin = join(home, '.bun', 'bin'); mkdirSync(bin, { recursive: true });
  const log = join(home, 'ssh.log');
  rmSync(log, { force: true });
  // the worker: eln answers · the sim sandbox probe passes · the apt line succeeds only when it waits for the held dpkg lock
  // (locked) · or the packages never install (missing)
  writeFileSync(join(bin, 'ssh'), [
    '#!/bin/bash', 'cmd="${@: -1}"',
    'if [[ $cmd == "eln --version" ]]; then echo "0.4.15-dev.0 x 91b5660089593eec2a6b5974ac8925f20f34b71c"; exit 0; fi',
    'if [[ $cmd == "unshare -rn true"* ]]; then exit 0; fi',
    `echo "$cmd" >> "${log}"`,
    `if [[ $cmd == *"check_packages()"* ]]; then ${mode === 'missing' ? 'exit 1' : '[[ $cmd == *"DPkg::Lock::Timeout="* ]] && exit 0 || exit 1'}; fi`,
    'exit 0', ''].join('\n'));
  chmodSync(join(bin, 'ssh'), 0o755);
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home };
  const r = spawnSync('bash', [join(repo, 'scripts', 'res', 'spot-actuator.sh'), 'version', 'spot-aws-sim', JSON.stringify({ aptPackages: [...aptPackages] })],
    { encoding: 'utf8', env, timeout: 60_000 }); // 출처: R-TST36 장면 한도(actuator version 단계 · fake ssh 즉답)
  return { status: r.status, out: `${r.stdout}${r.stderr}`, apt: existsSync(log) ? readFileSync(log, 'utf8').split('\n').find(l => l.includes('DPkg::Lock::Timeout=')) ?? '' : '' };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'SPOT-GATE-TOOLS-ZSH', title: 'The real actuator catch-up installs every gate interpreter, waits for the dpkg lock and fails when packages stay missing', async run(ctx) {
    const files = spawnSync('git', ['ls-files', 'scripts'], { maxBuffer: 256 * 1024 * 1024, cwd: repo, encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
    const heads = files.map(f => { try { return readFileSync(join(repo, f), 'utf8').slice(0, 160).split('\n')[0] ?? ''; } catch { return ''; } });
    const needed = gateInterpreters(heads);
    const offer = catchupArg(loadSpotPolicy(), null);
    const names = offer.aptPackages.map(x => x.split('=')[0]!); // every package carries its version since #57614
    const actuator = readFileSync(join(repo, 'scripts/res/spot-actuator.sh'), 'utf8');
    const boot = actuator.split('  launch)')[1]?.split('  version)')[0] ?? '';
    const bootWaits = /apt-get -o DPkg::Lock::Timeout=\d+ .*install -y -qq \$PK/u.test(boot)
      && boot.includes('pk=$(apt_specs)');
    const home = mkdtempSync(join(ctx.universeRoot, 'spot-gate-tools-'));
    try {
      const locked = actuatorRun(home, 'locked', offer.aptPackages);
      const missing = actuatorRun(home, 'missing', offer.aptPackages);
      const synthetic = gateInterpreters([...heads, '#!/usr/bin/env -S fish --login']);
      const measured = { bootWaits, needed, aptPackages: offer.aptPackages, uncovered: needed.filter(x => !names.includes(x)),
        locked: { status: locked.status, waits: locked.apt.includes('DPkg::Lock::Timeout=300'), zsh: locked.apt.includes('zsh') },
        missing: { status: missing.status, says: missing.out.includes(`packages missing on spot-aws-sim: ${offer.aptPackages.join(' ')}`) },
        syntheticUncovered: synthetic.filter(x => !names.includes(x)) };
      ctx.recorder.event('spot.gate-tools', measured);
      const ok = bootWaits && needed.includes('zsh') && measured.uncovered.length === 0 && locked.status === 0 && measured.locked.waits && measured.locked.zsh
        && missing.status === 1 && measured.missing.says && JSON.stringify(measured.syntheticUncovered) === JSON.stringify(['fish']);
      return ok ? { ok: true } : { ok: false, diff: JSON.stringify(measured) };
    } finally { rmSync(home, { recursive: true, force: true }); }
  } },
];
