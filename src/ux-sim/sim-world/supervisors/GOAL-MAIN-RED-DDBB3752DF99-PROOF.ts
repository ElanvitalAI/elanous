import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DEFAULT_HOSTS } from '../../../kit/resource-facts/defaults.js';
import type { SimWorldScenario } from '../scenario.js';

const root = resolve(import.meta.dir, '../../../..');
const file = 'src/kit/resource-facts/route-purposes.test.ts';
const before = 'a7cee9b3b6e36e478b3210d61a4a6f6ad183b191';
const suspectCommit = 'ddbb3752df99b33127e54268577e5ec998d54eda';
const suspectFile = 'src/kit/resource-facts/get.ts';
const ratchetFiles = [
  'scripts/ratchets/always-ratchets.test.ts',
  'scripts/ratchets/resource-facts-literals.test.ts',
  'scripts/ratchets/host-literals-new.test.ts',
  'scripts/ratchets/ledger-whole-read.test.ts',
  'scripts/ratchets/path-required-scenes.test.ts',
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-RED-DDBB3752DF99-PROOF',
  title: 'Main ratchet and resource-facts load-order repair pass on main and exit 1 when broken',
  async run(ctx) {
    const dir = mkdtempSync(join(tmpdir(), 'facts-load-proof-'));
    try {
      const clone = spawnSync('git', ['clone', '--quiet', '--shared', '--no-hardlinks', root, dir], { encoding: 'utf8' });
      if (clone.status !== 0) return { ok: false, diff: `Clone failed: ${clone.stderr || clone.error?.message}` };
      symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'), 'dir');
      const run = () => spawnSync('bun', ['test', file], { cwd: dir, encoding: 'utf8' });
      const green = run();
      const old = spawnSync('git', ['show', `${before}:${file}`], { cwd: root, encoding: 'utf8' });
      if (old.status !== 0 || !old.stdout.includes('g.FACT_KEYS_HELP.includes')) return { ok: false, diff: `Historical test unavailable: ${old.stderr}` };
      writeFileSync(join(dir, file), old.stdout);
      const red = run();
      const greenOutput = green.stdout + green.stderr;
      const redOutput = red.stdout + red.stderr;
      ctx.recorder.event('facts-load.proof', { greenStatus: green.status, redStatus: red.status });
      if (green.status !== 0 || !/\b6 pass\b/.test(greenOutput) || !/\b0 fail\b/.test(greenOutput)) return { ok: false, diff: `Repaired test did not pass: ${greenOutput}` };
      for (const first of ['route.ts', 'get.ts', 'index.ts', 'facts.ts', 'cli.ts']) {
        if (!redOutput.includes(`(fail) resource facts load when ${first} comes first`)) return { ok: false, diff: `Missing expected failure: ${redOutput}` };
      }
      if (red.status !== 1 || !/\b1 pass\b/.test(redOutput) || !/\b5 fail\b/.test(redOutput)) return { ok: false, diff: `Historical test did not fail as expected: ${redOutput}` };

      const liveFacts = spawnSync('bun', ['test', file], { cwd: root, encoding: 'utf8' });
      const liveFactsOutput = (liveFacts.stdout ?? '') + (liveFacts.stderr ?? '');
      if (liveFacts.status !== 0 || !/\b6 pass\b/.test(liveFactsOutput) || !/\b0 fail\b/.test(liveFactsOutput)) {
        return { ok: false, diff: `Expected ${file} on live main to pass (status=0, 6 pass, 0 fail); observed status=${liveFacts.status}\n${liveFactsOutput}` };
      }

      const oldGet = spawnSync('git', ['show', `${suspectCommit}:${suspectFile}`], { cwd: root, encoding: 'utf8' });
      if (oldGet.status !== 0 || !oldGet.stdout.includes('export const FACT_KEYS_HELP')) {
        return { ok: false, diff: `Expected historical ${suspectCommit}:${suspectFile} with FACT_KEYS_HELP; observed status=${oldGet.status} ${oldGet.stderr}` };
      }
      writeFileSync(join(dir, file), readFileSync(join(root, file), 'utf8'));
      writeFileSync(join(dir, suspectFile), oldGet.stdout);
      const removedGetRepair = run();
      const removedGetOutput = (removedGetRepair.stdout ?? '') + (removedGetRepair.stderr ?? '');
      if (removedGetRepair.status !== 1 || !/\b1 pass\b/.test(removedGetOutput) || !/\b5 fail\b/.test(removedGetOutput)) {
        return { ok: false, diff: `Expected removing ${suspectFile} repair to fail with status=1 (1 pass, 5 fail); observed status=${removedGetRepair.status}\n${removedGetOutput}` };
      }
      writeFileSync(join(dir, suspectFile), readFileSync(join(root, suspectFile), 'utf8'));

      const ratchetListRun = spawnSync('bun', ['scripts/ratchets/always-ratchets.ts', '--list'], { cwd: root, encoding: 'utf8' });
      const ratchetList = (ratchetListRun.stdout ?? '').trim().split('\n').filter(Boolean);
      if (ratchetListRun.status !== 0 || ratchetFiles.some((entry) => !ratchetList.includes(entry))) {
        return { ok: false, diff: `Expected always-ratchets.ts --list on main to exit 0 and include ${ratchetFiles.join(', ')}; observed status=${ratchetListRun.status}, count=${ratchetList.length}, stderr=${ratchetListRun.stderr}` };
      }

      const scenesRun = spawnSync('bun', ['scripts/ratchets/path-required-scenes.ts', '--list', '--changed', suspectFile], { cwd: root, encoding: 'utf8' });
      const requiredScenes = (scenesRun.stdout ?? '').trim().split('\n').filter(Boolean);
      if (scenesRun.status !== 0 || !requiredScenes.includes('apps/desktop/scripts/boot-smoke.test.ts')) {
        return { ok: false, diff: `Expected path-required-scenes.ts for ${suspectFile} to exit 0 with apps/desktop/scripts/boot-smoke.test.ts; observed status=${scenesRun.status}, scenes=${JSON.stringify(requiredScenes)}` };
      }

      const mainRatchetTargets = [...ratchetFiles, ...requiredScenes];
      const mainRatchet = spawnSync('bun', ['test', ...mainRatchetTargets], { cwd: root, encoding: 'utf8' });
      const mainRatchetOutput = (mainRatchet.stdout ?? '') + (mainRatchet.stderr ?? '');
      if (mainRatchet.status !== 0 || !/\b0 fail\b/.test(mainRatchetOutput) || /\b[1-9]\d* fail\b/.test(mainRatchetOutput)) {
        return { ok: false, diff: `Expected main ratchet checks (${mainRatchetTargets.join(', ')}) to pass (status=0, 0 fail); observed status=${mainRatchet.status}\n${mainRatchetOutput}` };
      }

      for (const ratchetSrc of ['scripts/ratchets/resource-facts-literals.ts', 'scripts/ratchets/resource-facts-literals.test.ts']) {
        writeFileSync(join(dir, ratchetSrc), readFileSync(join(root, ratchetSrc), 'utf8'));
      }
      const probeHost = DEFAULT_HOSTS[0]?.host;
      if (!probeHost) return { ok: false, diff: 'Expected DEFAULT_HOSTS to provide a non-empty host name; observed empty list' };
      const currentGet = readFileSync(join(root, suspectFile), 'utf8');
      writeFileSync(join(dir, suspectFile), `${currentGet}\nexport const _ratchetProofHost = ${JSON.stringify(probeHost)};\n`);
      const ratchetRed = spawnSync('bun', ['test', 'scripts/ratchets/resource-facts-literals.test.ts'], { cwd: dir, encoding: 'utf8' });
      const ratchetRedOutput = (ratchetRed.stdout ?? '') + (ratchetRed.stderr ?? '');
      ctx.recorder.event('main-ratchet.proof', {
        mainRatchetStatus: mainRatchet.status,
        removedGetRepairStatus: removedGetRepair.status,
        ratchetRedStatus: ratchetRed.status,
        requiredScenes,
      });
      if (ratchetRed.status !== 1 || !ratchetRedOutput.includes(`${suspectFile}: host 1 > 0`)) {
        return { ok: false, diff: `Expected resource-facts-literals ratchet to fail with status=1 and "${suspectFile}: host 1 > 0"; observed status=${ratchetRed.status}\n${ratchetRedOutput}` };
      }
      return { ok: true };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
}];
