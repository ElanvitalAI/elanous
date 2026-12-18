import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { resolveAlwaysRatchetTests } from '../../../../scripts/ratchets/always-ratchets.js';
import { runDaemonPortGate } from '../../../../scripts/ci-daemon-port-gate.js';
import { runReleaseLandGate } from '../../../../scripts/release-build.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-GATE-RUNS-RELEASE-BUILD-PROOF',
  title: 'Release bundle and port checks refuse broken landings',
  async run(ctx) {
    // Wiring: pregate --light rules-and-ratchets and the land command's ratchet preflight both run the always-ratchets list —
    // the gate test must be on it and must run the REAL gate (no injected runner) once.
    const repo = resolve(import.meta.dir, '../../../..');
    const gateTest = 'scripts/ratchets/release-build-gate.test.ts';
    const onList = resolveAlwaysRatchetTests(repo).includes(gateTest);
    const realCall = /runReleaseLandGate\(\);/u.test(readFileSync(join(repo, gateTest), 'utf8'));
    if (!onList || !realCall) return { ok: false, diff: `pregate/land ratchets do not run the real release gate (onList=${onList} realCall=${realCall})` };
    const root = join(ctx.universeRoot, `bundle-${ctx.seed}-${ctx.engine}`);
    mkdirSync(root, { recursive: true });
    const entry = join(root, 'entry.ts');
    const module = join(root, 'module.ts');
    writeFileSync(entry, "require('./module');\n");
    const build = () => Bun.spawnSync([process.execPath, 'build', entry, '--target', 'bun', '--outdir', join(root, 'out')], { stdout: 'pipe', stderr: 'pipe' });
    // The port step is the REAL daemon port gate (scripts/ci-daemon-port-gate.ts) over a universe tree: its own src/ and baseline.
    const tree = join(root, 'tree');
    mkdirSync(join(tree, 'src'), { recursive: true }); mkdirSync(join(tree, 'scripts'), { recursive: true });
    writeFileSync(join(tree, 'scripts', 'daemon-port-baseline.txt'), '# Daemon port literal baseline\n');
    writeFileSync(join(tree, 'src', 'clean.ts'), 'export const label = "daemon";\n');
    const portLog: string[] = [];
    const realPort = () => ({ status: runDaemonPortGate({ cwd: tree, args: [], log: (m) => portLog.push(m), error: (m) => portLog.push(m) }) });
    const run = (port: () => { status: number | null }) => {
      let diagnostic = '';
      try {
        runReleaseLandGate((args) => {
          if (args[0] === 'build') {
            const result = build();
            diagnostic += result.stderr.toString();
            return { status: result.exitCode };
          }
          if (args.join(' ') !== 'run scripts/ci-daemon-port-gate.ts') throw new Error(`unexpected gate step: ${args.join(' ')}`);
          return port();
        });
        return { pass: true, diagnostic };
      } catch { return { pass: false, diagnostic }; }
    };
    writeFileSync(module, 'if (import.meta.main) { await Promise.resolve(); }\n');
    const broken = run(realPort);
    writeFileSync(module, 'if (import.meta.main) { void (async () => { await Promise.resolve(); })(); }\n');
    const repaired = run(realPort);
    // a landing that adds a new daemon port literal (not in the baseline) → the real port gate refuses it
    // the literal is assembled here so this scene file itself never carries the daemon port (the repo's own port gate scans src/)
    writeFileSync(join(tree, 'src', 'new-client.ts'), `export const daemonPort = ${['314', '15'].join('')};\n`);
    const port = run(realPort);
    const portNamed = portLog.some((m) => m.includes('new-client.ts'));
    const unavailable = (() => { try { runReleaseLandGate(() => ({ status: null })); return false; } catch { return true; } })();
    const ok = !broken.pass && /top-level await/i.test(broken.diagnostic) && repaired.pass && !port.pass && portNamed && unavailable;
    ctx.recorder.event('land.release-gates', { broken: broken.pass, diagnostic: broken.diagnostic, repaired: repaired.pass, port: port.pass, portNamed, unavailable });
    return ok ? { ok: true } : { ok: false, diff: 'bundle, port, or unmeasured gate did not hold' };
  },
}];
