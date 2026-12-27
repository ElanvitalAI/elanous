import { stateDirSourceForChild } from '../../../agent/identity-env.js';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { liveReadinessGate, readinessPolicyPath, sceneToolInventory } from '../../../kit/host-readiness/index.js';
import { resetResourceFactsCache, resourceFacts } from '../../../kit/resource-facts/facts.js';
import { diskPackFiles, type PackFiles } from '../world-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const SERVER_COUNT = 30; // not-policy: synthetic guardian pulse size
const ONCE = 1; // not-policy: each scene file is read once
const ID = 'READINESS-READS-SCENES-ONCE';
const MINUTE = 60_000; // not-policy: gate cache lifetime
const BEFORE_EXPIRY = MINUTE - 1; // not-policy: just inside the cache lifetime
const FIRST_READ = 1; // not-policy: one pack in the installed fixture

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID,
  title: 'Read scene tools once while host facts and policy change',
  async run(ctx) {
    const previous = process.env.ELANOUS_STATE_DIR;
    const previousPolicy = process.env.RESOURCE_FACTS_POLICY;
    const previousLedger = process.env.RESOURCE_FACTS_LEDGER;
    process.env.ELANOUS_STATE_DIR = join(ctx.universeRoot, 'state');
    process.env.RESOURCE_FACTS_POLICY = join(ctx.universeRoot, 'facts.json');
    process.env.RESOURCE_FACTS_LEDGER = join(ctx.universeRoot, 'ledger.jsonl');
    try {
      const root = join(ctx.universeRoot, 'worlds');
      const shards = join(root, 'packs', 'sample');
      mkdirSync(shards, { recursive: true });
      const old = join(root, 'sim-world-sample.yaml');
      const inline = join(shards, 'inline.yaml');
      const broken = join(shards, 'broken.yaml');
      writeFileSync(old, 'schema: 1\nworld: sample\nscenarios:\n  - id: OLD\n    module: src/ux-sim/sim-world/sample/old.ts\n    tools: [oldtool]\n');
      writeFileSync(inline, 'schema: 1\nworld: sample\nscenarios: [{ id: INLINE, module: src/ux-sim/sim-world/sample/inline.ts, tools: [inlinetool] }]\n');
      writeFileSync(broken, 'tools: [broken');
      const reads = new Map<string, number>();
      const files: PackFiles = { ...diskPackFiles, read(path) {
        reads.set(path, (reads.get(path) ?? 0) + 1);
        return diskPackFiles.read(path);
      } };
      const policyPath = join(ctx.universeRoot, 'policy.yaml');
      const policyText = readFileSync(readinessPolicyPath(), 'utf8');
      writeFileSync(policyPath, policyText);
      const scenes = { root, files };
      const now = Date.now();
      for (let i = 0; i < SERVER_COUNT; i++) {
        writeFileSync(process.env.RESOURCE_FACTS_POLICY!, JSON.stringify({ hosts: Object.fromEntries(
          Array.from({ length: i + 1 }, (_, n) => [`sim-${n}`, { note: `pulse-${i}` }]),
        ) }));
        resetResourceFactsCache();
        const gate = liveReadinessGate(now, undefined, policyPath, scenes);
        assert.ok(gate.policy);
        assert.equal(resourceFacts().hosts.find(host => host.host === `sim-${i}`)?.note, `pulse-${i}`);
        assert.ok(gate.policy.toolchainBinaries.includes('oldtool'));
        assert.ok(gate.policy.toolchainBinaries.includes('inlinetool'));
      }
      assert.deepEqual([...reads.values()], [ONCE, ONCE, ONCE]);
      assert.deepEqual(sceneToolInventory(root, files), { tools: ['inlinetool', 'oldtool'], unreadable: [broken] });
      const repaired: PackFiles = { ...diskPackFiles };
      assert.deepEqual(sceneToolInventory(root, repaired).unreadable, [broken]);
      writeFileSync(broken, 'schema: 1\nworld: sample\nscenarios: [{ id: FIXED, module: src/ux-sim/sim-world/sample/fixed.ts, tools: [fixedtool] }]\n');
      assert.deepEqual(sceneToolInventory(root, repaired).unreadable, [broken]);
      const clock = Date.now;
      Date.now = () => clock() + MINUTE;
      try { assert.deepEqual(sceneToolInventory(root, repaired), { tools: ['fixedtool', 'inlinetool', 'oldtool'], unreadable: [] }); }
      finally { Date.now = clock; }
      writeFileSync(policyPath, policyText.replace('  on: true', '  on: false'));
      assert.equal(liveReadinessGate(now, undefined, policyPath, scenes).policy?.gate.on, false);
      writeFileSync(policyPath, 'schema: [');
      assert.equal(liveReadinessGate(now, undefined, policyPath, scenes).policy, null);
      assert.deepEqual([...reads.values()], [ONCE, ONCE, ONCE]);
      writeFileSync(policyPath, policyText);
      resetResourceFactsCache();
      const initial = liveReadinessGate(now, undefined, policyPath);
      assert.ok(initial.policy);
      writeFileSync(policyPath, 'schema: [');
      assert.ok(liveReadinessGate(now + BEFORE_EXPIRY, undefined, policyPath).policy);
      assert.equal(liveReadinessGate(now + MINUTE, undefined, policyPath).policy, null);
      writeFileSync(policyPath, policyText);
      resetResourceFactsCache();
      assert.ok(liveReadinessGate(now + MINUTE, undefined, policyPath).policy);
      writeFileSync(policyPath, 'schema: [');
      resetResourceFactsCache();
      assert.equal(liveReadinessGate(now + MINUTE, undefined, policyPath).policy, null);

      const installed = join(ctx.universeRoot, 'installed');
      const installedWorlds = join(ctx.universeRoot, 'installed-worlds');
      const state = join(ctx.universeRoot, 'installed-state');
      const scene = join(installedWorlds, 'sim-world-sample.yaml');
      const cache = join(state, 'scene-tool-inventory.json');
      mkdirSync(installed, { recursive: true }); mkdirSync(installedWorlds, { recursive: true });
      writeFileSync(scene, readFileSync(old));
      const modulePath = join(import.meta.dir, '../../../kit/host-readiness/index.ts');
      const revisionPath = join(import.meta.dir, '../../../version/code-revision.ts');
      const registryPath = join(import.meta.dir, '../world-registry.ts');
      const script = `import { sceneToolInventory, liveReadinessGate, judgeReadiness } from ${JSON.stringify(modulePath)};
import { setCodeRevisionRootForTesting } from ${JSON.stringify(revisionPath)};
import { diskPackFiles } from ${JSON.stringify(registryPath)};
setCodeRevisionRootForTesting(process.argv[1]);
let reads = 0; const read = diskPackFiles.read; diskPackFiles.read = p => { reads++; return read(p); };
const inventory = sceneToolInventory(process.argv[2]); const inventoryReads = reads;
const gate = liveReadinessGate(Date.now(), [], process.argv[3], { root: process.argv[2], files: diskPackFiles });
const errors = gate.policy ? judgeReadiness({}, gate.policy, 0, 0).toolchain?.errors : null;
console.log(JSON.stringify({ reads: inventoryReads, inventory, errors, policy: !!gate.policy }));`;
      const run = (worlds = installedWorlds) => {
        const child = spawnSync(process.execPath, ['-e', script, installed, worlds, policyPath],
          { encoding: 'utf8', env: { ...process.env, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(state) } });
        assert.equal(child.status, 0, child.stderr);
        return JSON.parse(child.stdout) as { reads: number; inventory: { tools: string[]; unreadable: string[] }; errors: Record<string, string>; policy: boolean };
      };
      writeFileSync(policyPath, policyText);
      writeFileSync(join(installed, 'install.json'), JSON.stringify({ commit: 'build-a' }));
      assert.equal(run().reads, FIRST_READ);
      assert.equal(run().reads, 0);
      writeFileSync(join(installed, 'install.json'), JSON.stringify({ commit: 'build-b' }));
      assert.equal(run().reads, FIRST_READ);
      const otherWorlds = join(ctx.universeRoot, 'other-worlds');
      mkdirSync(otherWorlds); writeFileSync(join(otherWorlds, 'sim-world-sample.yaml'), readFileSync(old));
      assert.equal(run(otherWorlds).reads, FIRST_READ);
      writeFileSync(cache, '{');
      assert.equal(run().reads, FIRST_READ);
      rmSync(cache);
      writeFileSync(scene, 'schema: 1\nworld: sample\nscenarios: [{ tools: wrong }]\n');
      const unreadable = join(installedWorlds, 'packs', 'sample', 'unreadable.yaml');
      mkdirSync(unreadable, { recursive: true });
      const brokenRun = run();
      assert.ok(brokenRun.policy);
      assert.deepEqual(brokenRun.inventory.unreadable, [unreadable, scene].sort());
      assert.ok(brokenRun.errors.sceneToolInventory.includes(scene));
      assert.ok(brokenRun.errors.sceneToolInventory.includes(unreadable));
      assert.equal(existsSync(cache), false);
      ctx.recorder.event('readiness.scene-reads', { reads: [...reads.values()], servers: SERVER_COUNT });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error));
    } finally {
      if (previous === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = previous;
      if (previousPolicy === undefined) delete process.env.RESOURCE_FACTS_POLICY;
      else process.env.RESOURCE_FACTS_POLICY = previousPolicy;
      if (previousLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER;
      else process.env.RESOURCE_FACTS_LEDGER = previousLedger;
      resetResourceFactsCache();
    }
  },
}];
