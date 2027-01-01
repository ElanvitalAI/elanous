import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { innerSample, runInner } from '../../../kit/homeostasis/inner.js';
import { heartbeatPath, homeoRoot } from '../../../kit/homeostasis/ledger.js';
import { innerPorts, outerPorts, spawnDoor } from '../../../kit/homeostasis/live.js';
import { stateDirSourceForChild } from '../../../instance/state-dir-source.js';
import { loadAgentHomeostasis, parseKitPolicy, readKitPolicyRaw } from '../../../kit/homeostasis/spec.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const alive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};

async function waitUntil(pred: () => boolean, timeoutMs: number): Promise<boolean> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (pred()) return true;
    await Bun.sleep(40);
  }
  return pred();
}

function killSpawnedFromLine(line: string): void {
  const m = /spawned pid (\d+)/u.exec(line);
  const pid = m ? Number(m[1]) : 0;
  if (pid > 1 && alive(pid)) {
    try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCENE-LEAVES-NO-WATCHDOG-BEHIND',
  title: 'Simulations and tests leave no inner watchdog behind; a missing program file ends it within two rounds',
  async run(ctx) {
    const seed = ctx.seed ?? 1;
    const priv = mkdtempSync(join(tmpdir(), `no-watchdog-scene-${seed}-`));
    const { spec } = loadAgentHomeostasis('guardian');
    const { policy } = parseKitPolicy(readKitPolicyRaw());
    if (!spec || !policy) return simWorldFailure('missing guardian homeostasis spec or kit policy');

    const spawnedPids: number[] = [];
    try {
      // ── C1: simulation / test state folders start NO inner watchdog by default ──
      const simFolders = [
        join(priv, '.universe', `run-${seed}`),
        join(priv, 'sim-world', `run-${seed}`),
        join(priv, '.elanous-test', `elt-${process.pid}-${seed}`, 'rail-landing-1'),
      ];
      for (const root of simFolders) {
        mkdirSync(root, { recursive: true });
        const doorRes = spawnDoor(['loop', 'homeostasis', 'inner', 'guardian'], root, `c1-door-${seed}`);
        killSpawnedFromLine(doorRes.line);
        const outerRes = outerPorts(root, policy).spawnInner('guardian');
        killSpawnedFromLine(outerRes.line);
        if (!doorRes.ok || !/skip/iu.test(doorRes.line)) {
          return simWorldFailure(`C1: spawnDoor did not skip simulated/test folder ${root}: ${JSON.stringify(doorRes)}`);
        }
        if (!outerRes.ok || !/skip/iu.test(outerRes.line)) {
          return simWorldFailure(`C1: outerPorts.spawnInner did not skip simulated/test folder ${root}: ${JSON.stringify(outerRes)}`);
        }
        const pidFile = join(homeoRoot(root), 'inner', 'guardian.pid');
        if (existsSync(pidFile)) {
          return simWorldFailure(`C1: pid file was created in simulated/test folder ${root}`);
        }
      }

      // Explicit option in a simulation folder starts the watchdog, and the scene ends it cleanly.
      const explicitRoot = join(priv, '.universe', `explicit-${seed}`);
      mkdirSync(explicitRoot, { recursive: true });
      const explicitDoor = spawnDoor(
        ['loop', 'homeostasis', 'inner', 'guardian', '--allow-sim'],
        explicitRoot,
        `c1-explicit-${seed}`,
        undefined,
        argv => [process.execPath, '-e', 'const fs=require("node:fs"),p=require("node:path");fs.mkdirSync(p.join(process.env.ELANOUS_STATE_DIR,"homeostasis","inner"),{recursive:true});fs.writeFileSync(p.join(process.env.ELANOUS_STATE_DIR,"homeostasis","inner","guardian.pid"),String(process.pid));setInterval(()=>{},1000);', ...argv],
      );
      const explicitMatch = /spawned pid (\d+)/u.exec(explicitDoor.line);
      const explicitPid = explicitMatch ? Number(explicitMatch[1]) : 0;
      if (explicitPid > 1) spawnedPids.push(explicitPid);
      if (!explicitDoor.ok || explicitPid <= 1) {
        return simWorldFailure(`C1: explicit --allow-sim did not start watchdog: ${JSON.stringify(explicitDoor)}`);
      }
      const explicitReady = await waitUntil(() => existsSync(join(homeoRoot(explicitRoot), 'inner', 'guardian.pid')), 3000);
      if (!explicitReady) return simWorldFailure('C1: explicit watchdog did not write its pid file');
      try { process.kill(explicitPid, 'SIGTERM'); } catch { /* gone */ }
      const explicitGone = await waitUntil(() => !alive(explicitPid), 3000);
      if (!explicitGone) return simWorldFailure('C1: explicit watchdog did not end on SIGTERM');

      // ── C2: a running watchdog whose program file is removed ends within two rounds and never recreates its state folder ──
      const c2Dir = join(priv, `c2-${seed}`);
      const c2State = join(c2Dir, 'state');
      const c2Bin = join(c2Dir, 'bin');
      mkdirSync(c2State, { recursive: true });
      mkdirSync(c2Bin, { recursive: true });
      const entryFile = join(c2Bin, 'elanous-watchdog-entry.ts');
      const innerMod = join(REPO, 'src', 'kit', 'homeostasis', 'inner.ts').replaceAll('\\', '/');
      const liveMod = join(REPO, 'src', 'kit', 'homeostasis', 'live.ts').replaceAll('\\', '/');
      const specMod = join(REPO, 'src', 'kit', 'homeostasis', 'spec.ts').replaceAll('\\', '/');
      const ledgerMod = join(REPO, 'src', 'kit', 'homeostasis', 'ledger.ts').replaceAll('\\', '/');
      writeFileSync(entryFile, [
        `import { existsSync, mkdirSync, writeFileSync } from 'node:fs';`,
        `import { join } from 'node:path';`,
        `import { runInner } from ${JSON.stringify(innerMod)};`,
        `import { innerPorts } from ${JSON.stringify(liveMod)};`,
        `import { loadAgentHomeostasis } from ${JSON.stringify(specMod)};`,
        `import { homeoRoot } from ${JSON.stringify(ledgerMod)};`,
        `const stateRoot = process.env.ELANOUS_STATE_DIR!;`,
        `if (process.env.ELANOUS_STATE_DIR_SOURCE !== 'explicit') throw new Error('Incorrect child state root provenance');`,
        `const { spec } = loadAgentHomeostasis('guardian');`,
        `if (!spec) process.exit(2);`,
        `const fastSpec = { ...spec, inner: { ...spec.inner, sampleSec: 0.1 } };`,
        `mkdirSync(join(homeoRoot(stateRoot), 'inner'), { recursive: true });`,
        `writeFileSync(join(homeoRoot(stateRoot), 'inner', 'guardian.pid'), String(process.pid));`,
        `const entry = process.argv[1];`,
        `const opts = {`,
        `  entryExists: () => !entry || existsSync(entry),`,
        `  onMissingEntry: (rounds: number) => console.log(\`homeostasis inner guardian: program file missing \${rounds} rounds in a row — exiting\`),`,
        `};`,
        `await runInner(fastSpec, innerPorts(fastSpec, stateRoot), opts);`,
      ].join('\n'));

      const childEnv: NodeJS.ProcessEnv = { ...process.env, ELANOUS_STATE_DIR: c2State, ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(c2State, process.env) };
      const child = Bun.spawn([process.execPath, entryFile], {
        cwd: REPO,
        env: childEnv,
        stdout: 'pipe',
        stderr: 'pipe',
      });
      if (child.pid) spawnedPids.push(child.pid);

      const hbReady = await waitUntil(() => existsSync(heartbeatPath(c2State, 'guardian')), 5000);
      if (!hbReady) return simWorldFailure('C2: running watchdog never wrote its initial heartbeat');

      // Remove both the program file and the state folder while the watchdog is running.
      unlinkSync(entryFile);
      rmSync(c2State, { recursive: true, force: true });

      const exited = await Promise.race([
        child.exited.then(code => ({ done: true as const, code })),
        Bun.sleep(3000).then(() => ({ done: false as const, code: -1 })),
      ]);
      if (!exited.done) {
        try { child.kill('SIGKILL'); } catch { /* gone */ }
        return simWorldFailure('C2: watchdog did not exit by itself within two rounds after program file removal');
      }
      const out = (await new Response(child.stdout).text()).trim();
      if (exited.code !== 0 || out.split('\n').filter(Boolean).length !== 1) {
        return simWorldFailure(`C2: expected exit 0 with one line, got code=${exited.code} out=${JSON.stringify(out)}`);
      }
      if (existsSync(c2State)) {
        return simWorldFailure('C2: watchdog recreated its state folder after program file removal');
      }

      // ── E1: program file away for one round only (update replaces it) -> watchdog goes on ──
      const e1State = join(priv, `e1-${seed}`);
      mkdirSync(e1State, { recursive: true });
      const e1Spec = { ...spec, inner: { ...spec.inner, sampleSec: 0.01 } };
      let round = 0;
      let missingLines = 0;
      const e1Opts = {
        maxSamples: 3,
        sleep: async () => {},
        entryExists: () => {
          round++;
          return round !== 2; // away on round 2 only, back on round 3 & 4
        },
        onMissingEntry: () => { missingLines++; },
      };
      const e1Samples = await runInner(e1Spec, innerPorts(e1Spec, e1State), e1Opts as Parameters<typeof runInner>[2]);
      if (e1Samples !== 3 || missingLines !== 0) {
        return simWorldFailure(`E1: expected 3 samples and 0 exits when entry missing for 1 round, got samples=${e1Samples} missingLines=${missingLines}`);
      }

      // ── E2: a real state folder still gets its watchdogs ──
      const e2RealState = join('/tmp', `real-customer-home-${seed}-${process.pid}-${Date.now()}`);
      mkdirSync(e2RealState, { recursive: true });
      try {
        const e2Res = spawnDoor(
          ['loop', 'homeostasis', 'inner', 'guardian'],
          e2RealState,
          `e2-real-${seed}`,
          undefined,
          argv => [process.execPath, '-e', 'process.exit(0)', ...argv],
        );
        killSpawnedFromLine(e2Res.line);
        if (!e2Res.ok || !e2Res.line.startsWith('spawned pid ')) {
          return simWorldFailure(`E2: real state folder did not spawn watchdog: ${JSON.stringify(e2Res)}`);
        }

        ctx.recorder.event('homeostasis.no_watchdog_behind', {
          seed,
          c1Skipped: simFolders.length,
          c2Out: out,
          e1Samples,
          e2Line: e2Res.line,
        });
        return { ok: true };
      } finally {
        rmSync(e2RealState, { recursive: true, force: true });
      }
    } finally {
      for (const pid of spawnedPids) {
        if (pid > 1 && alive(pid)) {
          try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
        }
      }
      rmSync(priv, { recursive: true, force: true });
    }
  },
}];
