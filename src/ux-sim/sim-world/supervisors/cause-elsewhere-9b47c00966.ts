// CAUSE-ELSEWHERE-9B47C00966 — runtimeRoot exposes shipped code root independently of ELANOUS_RUNTIME_ROOT
// Real: runtimeRoot, elanousCliArgv, elanousHomeDir, elanousStateDir, elanousBinDir. Synthetic: override dir in ctx.universeRoot.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  elanousBinDir,
  elanousCliArgv,
  elanousHomeDir,
  elanousStateDir,
  runtimeRoot,
} from '../../../instance/cli-bin.js';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const EXPECTED_SHIPPED_ROOT = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CAUSE-ELSEWHERE-9B47C00966',
    title: 'runtimeRoot exposes shipped code root independently of ELANOUS_RUNTIME_ROOT',
    async run(ctx) {
      const overrideRoot = join(ctx.universeRoot, 'override-runtime');
      mkdirSync(join(overrideRoot, 'bin'), { recursive: true });
      writeFileSync(join(overrideRoot, 'bin', 'elanous.mjs'), '// synthetic override entry\n');

      const previous = process.env.ELANOUS_RUNTIME_ROOT;
      try {
        // 1. Without ELANOUS_RUNTIME_ROOT: runtimeRoot() and shipped accessors all resolve to EXPECTED_SHIPPED_ROOT.
        delete process.env.ELANOUS_RUNTIME_ROOT;
        const withoutOverrideDefault = runtimeRoot();
        const withoutOverrideOpt = runtimeRoot({ shipped: true });
        const withoutOverrideFn = typeof runtimeRoot.shipped === 'function' ? runtimeRoot.shipped() : null;
        const withoutOverrideProp = runtimeRoot.shippedCodeRoot ?? null;
        const shippedCli = elanousCliArgv();

        // 2. With ELANOUS_RUNTIME_ROOT set to overrideRoot:
        //    - runtimeRoot() (E1) still honours the override and elanousCliArgv() resolves the override entry.
        //    - runtimeRoot({ shipped: true }), runtimeRoot.shipped(), and runtimeRoot.shippedCodeRoot (C1/U1)
        //      still return EXPECTED_SHIPPED_ROOT independently of ELANOUS_RUNTIME_ROOT.
        process.env.ELANOUS_RUNTIME_ROOT = overrideRoot;
        const withOverrideDefault = runtimeRoot();
        const withOverrideOpt = runtimeRoot({ shipped: true });
        const withOverrideFn = typeof runtimeRoot.shipped === 'function' ? runtimeRoot.shipped() : null;
        const withOverrideProp = runtimeRoot.shippedCodeRoot ?? null;
        const overrideCli = elanousCliArgv();

        // 3. U1: run through the shipped entry (`bin/elanous.mjs`) with ELANOUS_RUNTIME_ROOT overridden.
        const fakeHome = join(ctx.universeRoot, 'home');
        const fakeInstall = join(ctx.universeRoot, 'install');
        const fakeState = join(ctx.universeRoot, 'state');
        mkdirSync(fakeState, { recursive: true });
        const shippedEntry = spawnElanousSync(['--version'], {
          stateDir: fakeState,
          bin: join(EXPECTED_SHIPPED_ROOT, 'bin', 'elanous.mjs'),
          cwd: ctx.universeRoot,
          env: {
            ...process.env,
            HOME: fakeHome,
            ELANOUS_HOME: fakeInstall,
            ELANOUS_STATE_DIR: fakeState,
            ELANOUS_STATE_DIR_SOURCE: 'explicit',
            ELANOUS_RUNTIME_ROOT: overrideRoot,
          },
          encoding: 'utf8',
          timeout: 30000, // source: simkit/shipped-entry subprocess bound
        });

        // 4. E1: other helpers in cli-bin.ts stay unchanged.
        const env: NodeJS.ProcessEnv = { NODE_ENV: 'test', ELANOUS_HOME: fakeInstall, ELANOUS_STATE_DIR: fakeState };
        const homeDir = elanousHomeDir(env, fakeHome);
        const stateDir = elanousStateDir(env, fakeHome);
        const binDir = elanousBinDir(env, fakeHome);

        const observed = {
          withoutOverrideDefault,
          withoutOverrideOpt,
          withoutOverrideFn,
          withoutOverrideProp,
          withOverrideDefault,
          withOverrideOpt,
          withOverrideFn,
          withOverrideProp,
          shippedCli,
          overrideCli,
          homeDir,
          stateDir,
          binDir,
        };
        ctx.recorder.event('cause-elsewhere-9b47c00966', observed);

        if (withoutOverrideDefault !== EXPECTED_SHIPPED_ROOT) {
          return simWorldFailure('C1: runtimeRoot() without override must return shipped code root', JSON.stringify(observed));
        }
        if (withOverrideOpt !== EXPECTED_SHIPPED_ROOT || withoutOverrideOpt !== EXPECTED_SHIPPED_ROOT) {
          return simWorldFailure('C1: runtimeRoot({ shipped: true }) must return shipped code root independently of ELANOUS_RUNTIME_ROOT', JSON.stringify(observed));
        }
        if (withOverrideFn !== EXPECTED_SHIPPED_ROOT || withoutOverrideFn !== EXPECTED_SHIPPED_ROOT) {
          return simWorldFailure('C1: runtimeRoot.shipped() must return shipped code root independently of ELANOUS_RUNTIME_ROOT', JSON.stringify(observed));
        }
        if (withOverrideProp !== EXPECTED_SHIPPED_ROOT || withoutOverrideProp !== EXPECTED_SHIPPED_ROOT) {
          return simWorldFailure('C1: runtimeRoot.shippedCodeRoot must equal shipped code root independently of ELANOUS_RUNTIME_ROOT', JSON.stringify(observed));
        }
        if (withOverrideDefault !== overrideRoot) {
          return simWorldFailure('E1: runtimeRoot() must continue to honour ELANOUS_RUNTIME_ROOT when set', JSON.stringify(observed));
        }
        if (overrideCli[1] !== join(overrideRoot, 'bin', 'elanous.mjs') || shippedCli[1] !== join(EXPECTED_SHIPPED_ROOT, 'bin', 'elanous.mjs')) {
          return simWorldFailure('E1: elanousCliArgv() must continue to follow runtimeRoot()', JSON.stringify(observed));
        }
        if (shippedEntry.status !== 0 || runtimeRoot({ shipped: true }) !== EXPECTED_SHIPPED_ROOT || runtimeRoot.shipped() !== EXPECTED_SHIPPED_ROOT) {
          return simWorldFailure('U1: shipped entry and runtimeRoot shipped accessors must succeed independently of ELANOUS_RUNTIME_ROOT', JSON.stringify({ status: shippedEntry.status, stderr: shippedEntry.stderr, ...observed }));
        }
        if (homeDir !== fakeInstall || stateDir !== fakeState || binDir !== join(fakeInstall, 'bin')) {
          return simWorldFailure('E1: other cli-bin helpers must remain unchanged', JSON.stringify(observed));
        }
        return { ok: true };
      } finally {
        if (previous === undefined) delete process.env.ELANOUS_RUNTIME_ROOT;
        else process.env.ELANOUS_RUNTIME_ROOT = previous;
      }
    },
  },
];
