import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { simWorldScenarios as caps } from '../desktop/win-native-caps.js';
import { simWorldScenarios as remote } from '../desktop/win-native-remote-federation.js';
import { simWorldScenarios as office } from '../desktop/GOAL-OFFICE-RELAY-CROSS-PC-HANDOFF-PROOF.js';
import { simWorldScenarios as failStruct } from './GOAL-FAIL-STRUCT-7D43B2BBC5B81B8B8A60-1345-PROOF.js';
import { simWorldScenarios as hotSplit } from './HOT-FILE-SPLIT-CLIENT-3B5F76.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const files = [
  'src/ux-sim/sim-world/desktop/win-native-caps.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-native-remote-federation.sim.test.ts',
  'src/ux-sim/sim-world/supervisors/GOAL-FAIL-STRUCT-7D43B2BBC5B81B8B8A60-1345-PROOF.sim.test.ts',
  'src/ux-sim/sim-world/supervisors/HOT-FILE-SPLIT-CLIENT-3B5F76.sim.test.ts',
  'src/ux-sim/sim-world/desktop/GOAL-OFFICE-RELAY-CROSS-PC-HANDOFF-PROOF.sim.test.ts',
];

export function assertNoMergeDamage(program: ts.Program, source: ts.SourceFile): void {
  const duplicates = new Set([2300, 2393, 2451]);
  const diagnostics = [
    ...program.getSyntacticDiagnostics(source),
    ...program.getSemanticDiagnostics(source).filter(diagnostic => duplicates.has(diagnostic.code)),
  ];
  assert.equal(diagnostics.length, 0, `merge damage in ${source.fileName}: ${diagnostics.map(d => ts.flattenDiagnosticMessageText(d.messageText, ' ')).join('; ')}`);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-0122FBCB1F43-PROOF',
  title: 'The five simulation fixtures supply product reads',
  async run(ctx) {
    try {
      const config = ts.readConfigFile(join(root, 'tsconfig.json'), ts.sys.readFile);
      assert.equal(config.error, undefined, 'TypeScript configuration must be readable');
      const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
      assert.equal(parsed.errors.length, 0, 'TypeScript configuration must parse');
      const paths = files.map(file => join(root, file));
      const program = ts.createProgram(paths, { ...parsed.options, noEmit: true, incremental: false, composite: false });
      for (const path of paths) {
        const source = program.getSourceFile(path);
        assert.ok(source, `source must load: ${path}`);
        assertNoMergeDamage(program, source);
        const missing = program.getSemanticDiagnostics(source).filter(d => ts.flattenDiagnosticMessageText(d.messageText, ' ').includes("Property 'readProduct' is missing"));
        assert.equal(missing.length, 0, `readProduct must be present: ${path}`);
      }
      assert.throws(() => ctx.readProduct('src/does-not-exist-0122fbcb1f43.ts'), /product file expected an existing file/);

      // These real scenario entry points supply their own fake OS, relay and worker
      // boundaries. Keep each universe separate, and check receipts independently.
      const groups = [
        { world: 'desktop', scenes: caps },
        { world: 'desktop', scenes: remote },
        { world: 'supervisors', scenes: failStruct },
        { world: 'supervisors', scenes: hotSplit },
        { world: 'desktop', scenes: office },
      ] as const;
      const observed = new Map<string, Readonly<Record<string, unknown>>[]>();
      const recorder = {
        ...ctx.recorder,
        event(name: string, data?: Readonly<Record<string, unknown>>) {
          const entries = observed.get(name) ?? [];
          entries.push(data ?? {});
          observed.set(name, entries);
          ctx.recorder.event(name, data);
        },
      };
      let ran = 0;
      for (const group of groups) {
        for (const scene of group.scenes) {
          const universeRoot = join(ctx.universeRoot, `fixture-${scene.id}`);
          mkdirSync(universeRoot, { recursive: true });
          const result = await scene.run({ ...ctx, world: group.world, scenarioId: scene.id, universeRoot, recorder });
          assert.deepEqual(result, { ok: true }, `${scene.id} must succeed`);
          ran++;
        }
      }
      assert.equal(ran, 9, 'all affected scenario entries ran');
      assert.ok(observed.has('win-native-caps.doctor'));
      assert.equal(observed.get('win-native-caps.edges')?.length, 6);
      assert.equal(observed.get('win-native-remote-federation.core')?.[0]?.auditRows, 18);
      const killed = observed.get('win-native-remote-federation.edges')?.[0]?.killedOnTimeout;
      assert.ok(typeof killed === 'number' && killed > 0, 'the timed-out fake SSH child was killed');
      const frozen = observed.get('transport-frozen')?.[0];
      assert.equal(frozen?.healMail, 1);
      assert.ok(frozen?.checks && typeof frozen.checks === 'object');
      assert.equal(Reflect.get(frozen.checks, 'oneRow'), true);
      assert.equal(Reflect.get(frozen.checks, 'e1Red'), true);
      assert.ok(observed.has('hot-file-split.client'));
      assert.deepEqual(observed.get('office-relay.receipt')?.map(entry => [entry.state, entry.starts, entry.receives]), [
        ['started', 1, 1], ['hash-mismatch', 0, 1], ['expired', 0, 1],
      ]);
      ctx.recorder.event('main-types.checked', { files: 5, missing: 0, failedRead: 'reported', scenarios: ran });
      return { ok: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return simWorldFailure(`Type check proof failed: ${message}`, message);
    }
  },
}];
