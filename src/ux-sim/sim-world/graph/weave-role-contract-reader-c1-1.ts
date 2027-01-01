// WEAVE-ROLE-CONTRACT-READER-C1-1 — role-contract reader and test pass on both old-form and Weave graphs
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml, stringify } from 'yaml';
import { weaveFromOldForm } from '../../../graph-v2/from-old-form.js';
import { graphDocument, isWeave, oldFormText, readGraphFile } from '../../../graph-v2/graph-document.js';
import { sceneChildTestCommand, sceneChildTestEnv } from '../../simkit/scene-child-test.js';
import {
  readUnitRoleDeclarations,
  validateRoleContract,
  validateUnitRoleDeclarations,
} from '../../../../scripts/graph-units/role-contract.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const EXPECTED_TEST_NAMES = [
  'rejects a driver-free bypass even when another path has a driver',
  'accepts covered deliverables and observers',
  'rejects a missing role',
  'rejects an invalid role',
  'rejects a required deliverable path without a driver',
  'rejects an observer with no upstream driver',
  'rejects a disconnected driver',
  'rejects an unreachable required deliverable',
  'accepts verifier role alongside driver/observer and rejects verifier without upstream driver',
  'accepts truthful observer roles on the author unit without masking observer gaps',
  'keeps author-dialogue driver and verifier instead of masking them as observers',
  'protects recipe: none and tools: none nodes from claiming role driver',
  'accepts explicit non-driver roles on green and pr journey units while rejecting driver mislabeling',
  'accepts explicit observer roles for read-only entry and dispatch-pod units without treating observation as driving',
  'fails closed on unreachable deliverables or missing roles in observationOnly mode',
  'fails closed on invalid YAML or broken Weave graph',
] as const;

const OBSERVATION_ONLY_UNITS = [
  'graphs/journey/units/author/author.yaml',
  'graphs/journey/units/green/green.yaml',
  'graphs/journey/units/pr/pr.yaml',
  'graphs/units/entry/entry.yaml',
  'graphs/units/dispatch-pod/dispatch-pod.yaml',
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WEAVE-ROLE-CONTRACT-READER-C1-1',
    title: 'role-contract reader and test pass on both old-form and Weave graphs',
    async run(ctx) {
      const repoRoot = join(import.meta.dir, '../../../..');
      const testPath = join(repoRoot, 'scripts/graph-units/role-contract.test.ts');
      const testSource = readFileSync(testPath, 'utf8');
      const EXISTING_TEST_NAMES = EXPECTED_TEST_NAMES;
      const missingTests = EXISTING_TEST_NAMES.filter((name) => !testSource.includes(`test('${name}'`));
      if (missingTests.length > 0) {
        return simWorldFailure(
          'missing-existing-tests',
          `Missing expected test names in role-contract.test.ts: ${missingTests.join(', ')}`,
        );
      }

      const childTest = Bun.spawnSync(sceneChildTestCommand(['scripts/graph-units/role-contract.test.ts']), {
        cwd: repoRoot,
        stdout: 'pipe',
        stderr: 'pipe',
        env: sceneChildTestEnv(),
      });
      const childOutput = `${childTest.stdout.toString('utf8')}\n${childTest.stderr.toString('utf8')}`;
      const testRun = { status: childTest.exitCode };
      const testOutput = childOutput;
      if (testRun.status !== 0 || !/\b16\s+pass\b/.test(testOutput) || !/\b0\s+fail\b/.test(testOutput)) {
        return simWorldFailure('role-contract-test-failed', `bun test failed (status=${String(testRun.status)}): ${testOutput.trim()}`);
      }
      ctx.recorder.event('graph.role-contract.test-suite', {
        exitCode: childTest.exitCode,
        passed16: /\b16 pass\b/.test(childOutput),
        failed0: /\b0 fail\b/.test(childOutput),
      });
      if (childTest.exitCode !== 0 || !/\b16 pass\b/.test(childOutput) || !/\b0 fail\b/.test(childOutput)) {
        return simWorldFailure(
          'role-contract-test-suite-failed',
          `bun test scripts/graph-units/role-contract.test.ts failed (exit=${childTest.exitCode}): ${childOutput.slice(0, 600)}`,
        );
      }

      const targetDeliverable = 'done';
      for (const relPath of OBSERVATION_ONLY_UNITS) {
        const fullPath = join(repoRoot, relPath);
        const source = readFileSync(fullPath, 'utf8');
        const oldYaml = oldFormText(source, fullPath);
        const weaveYaml = isWeave(parseYaml(source))
          ? source
          : weaveFromOldForm(oldYaml, { trusted: true }).text;
        const lowered = graphDocument(weaveYaml, fullPath, { justToShow: true }) as { nodes?: unknown[] };
        if (!Array.isArray(lowered?.nodes) || lowered.nodes.length === 0) {
          return simWorldFailure('weave-lower-failed', `${relPath} failed to lower via graphDocument`);
        }

        for (const [form, yaml] of [['old', oldYaml], ['weave', weaveYaml]] as const) {
          const decl = readUnitRoleDeclarations(yaml);
          const errors = validateUnitRoleDeclarations(yaml, [targetDeliverable], { observationOnly: true });
          const readOnlyKeys = Object.keys(decl.readOnlyNodes);
          const driverClaim = validateRoleContract({
            graph: decl.graph,
            roles: { ...decl.roles, [readOnlyKeys[0]!]: 'driver' },
            requiredDeliverables: [targetDeliverable],
            observationOnly: true,
            readOnlyNodes: decl.readOnlyNodes,
          });
          if (
            readOnlyKeys.length === 0
            || !Object.values(decl.roles).every((role) => role === 'observer')
            || errors.length !== 0
            || driverClaim.length === 0
          ) {
            return simWorldFailure(
              'observation-unit-mismatch',
              `${relPath} (${form}) mismatch: errors=${JSON.stringify(errors)} driverClaim=${JSON.stringify(driverClaim)}`,
            );
          }
        }
      }

      const dialoguePath = join(repoRoot, 'graphs/journey/units/author-dialogue/author-dialogue.yaml');
      const dialogueSource = readFileSync(dialoguePath, 'utf8');
      const dialogueOld = oldFormText(dialogueSource, dialoguePath);
      const dialogueWeave = isWeave(parseYaml(dialogueSource))
        ? dialogueSource
        : weaveFromOldForm(dialogueOld, { trusted: true }).text;

      for (const [form, yaml] of [['old', dialogueOld], ['weave', dialogueWeave]] as const) {
        const decl = readUnitRoleDeclarations(yaml);
        const errors = validateUnitRoleDeclarations(yaml, [targetDeliverable]);
        ctx.recorder.event('graph.role-contract.dialogue', {
          form,
          authorRole: decl.roles.author,
          judgeRole: decl.roles.judge,
          implementRole: decl.roles.implement,
          implementReadOnly: decl.readOnlyNodes.implement === true,
          authorReadOnly: decl.readOnlyNodes.author === true,
          errors,
        });
        if (
          decl.roles.author !== 'driver'
          || decl.roles.judge !== 'verifier'
          || decl.roles.implement !== 'observer'
          || decl.readOnlyNodes.implement !== true
          || decl.readOnlyNodes.author !== undefined
          || errors.length !== 0
        ) {
          return simWorldFailure(
            'dialogue-role-mismatch',
            `${form} author-dialogue mismatch: roles=${JSON.stringify(decl.roles)} errors=${JSON.stringify(errors)}`,
          );
        }
      }

      const authorPath = join(repoRoot, 'graphs/journey/units/author/author.yaml');
      const tamperedDoc = readGraphFile(authorPath) as { nodes: Array<{ node_id: string; role?: string }> };
      tamperedDoc.nodes.find((n) => n.node_id === targetDeliverable)!.role = 'driver';
      const tamperedOld = stringify(tamperedDoc);
      const tamperedWeave = weaveFromOldForm(tamperedOld, { trusted: true }).text;

      for (const [form, yaml] of [['old', tamperedOld], ['weave', tamperedWeave]] as const) {
        const errors = validateUnitRoleDeclarations(yaml, [targetDeliverable], { observationOnly: true });
        ctx.recorder.event('graph.role-contract.tampered', { form, errors });
        if (errors.length !== 1 || errors[0] !== 'Read-only node done cannot claim role driver') {
          return simWorldFailure(
            'tampered-role-not-rejected',
            `${form} tampered author mismatch: ${JSON.stringify(errors)}`,
          );
        }
      }

      for (const invalid of ['', ':::', 'apiVersion: elanous.dev/graph/v2\ngraph:\n  id: broken\n']) {
        let rejected = false;
        try { readUnitRoleDeclarations(invalid); } catch { rejected = true; }
        if (!rejected) return simWorldFailure('invalid-graph-accepted', `Invalid graph accepted: ${JSON.stringify(invalid)}`);
      }
      return { ok: true };
    },
  },
];
