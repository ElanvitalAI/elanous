import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnElanousBun } from '../../../instance/spawn-elanous.js';
import { evaluateRelayLoad40, simWorldScenarios as relayScenarios, type RelayLoad40Result } from '../simkit/atelier-relay-load-40.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELAY-LOAD-P95-IS-ONE-NUMBER',
  title: 'The real relay load scene rejects each divergent run p95',
  async run(ctx) {
    const failures: string[] = [];
    const entrance = relayScenarios.find((s) => s.id === 'ATELIER-RELAY-LOAD-40');
    // Drive the shipped CLI in an isolated child. The preload is only an input seam:
    // it changes the recorded by-kind value before the original scenario evaluates it.
    try {
      const childRoot = join(ctx.universeRoot, 'cli-p95');
      mkdirSync(childRoot, { recursive: true });
      const preload = join(childRoot, 'inject.ts');
      const target = resolve(import.meta.dir, '../simkit/atelier-relay-load-40.ts');
      const observation = join(childRoot, 'input.json');
      writeFileSync(preload, `import { writeFileSync } from 'node:fs';\nimport { simWorldScenarios } from ${JSON.stringify(target)};\nconst scene = simWorldScenarios[0]; const realRun = scene.run;\nscene.run = async ctx => realRun({ ...ctx, recorder: { ...ctx.recorder, event(kind, data) { if (kind === 'grant.relay.load40') { data.latencyByKindMs.run = { ...data.latencyByKindMs.run, p95: data.runP95Ms + 1 }; writeFileSync(${JSON.stringify(observation)}, JSON.stringify([data.runP95Ms, data.runLatencyMs.p95, data.latencyByKindMs.run.p95])); } ctx.recorder.event(kind, data); } } });\n`);
      const child = spawnElanousBun([`--test=${childRoot}`, 'sim', 'run', 'simkit/ATELIER-RELAY-LOAD-40', '--engine', 'legacy', '--seeds', '1', '--json'], {
        stateDir: childRoot,
        env: { ...process.env, ELANOUS_STATE_DIR: childRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit', BUN_OPTIONS: `--preload=${preload}` },
        stdout: 'pipe', stderr: 'pipe',
      });
      const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      const receipt = JSON.parse(stdout);
      const input = existsSync(observation) ? JSON.parse(readFileSync(observation, 'utf8')) : null;
      if (!Array.isArray(input) || input.length !== 3 || input[0] !== input[1] || input[2] !== input[0] + 1) {
        failures.push(`U1 CLI input: expected scalar and run summary equal with only by-kind p95 increased by 1, observed ${JSON.stringify(input)}`);
      }
      const row = receipt.runs?.[0];
      const diff = row?.firstDiff as string | undefined;
      const latency = diff?.startsWith('run-latency=') ? JSON.parse(diff.slice('run-latency='.length)) : null;
      if (exit !== 1 || receipt.ref !== 'simkit/ATELIER-RELAY-LOAD-40' || receipt.verdict !== 'red' ||
          row?.verdicts?.legacy !== 'regression' || !latency || latency.runP95Ms !== latency.run.p95 || latency.byKind.run.p95 !== latency.runP95Ms + 1) {
        failures.push(`U1 CLI by-kind: expected shipped sim run to reject only by-kind p95 increased by 1, observed exit=${exit} receipt=${JSON.stringify(receipt)} stderr=${JSON.stringify(stderr)}`);
      }
    } catch (error) {
      failures.push(`U1 CLI by-kind: expected shipped sim run to reject only by-kind p95 increased by 1, observed ${String(error)}`);
    }
    for (const variant of ['by-kind', 'run-latency', 'run-p95', 'agree'] as const) {
      const part = variant === 'agree' ? 'E1' : 'C1';
      let observed: number[] | undefined;
      let emitted = false;
      try {
        if (!entrance) throw new Error('ATELIER-RELAY-LOAD-40 entrance missing');
        const recorder = {
          ...ctx.recorder,
          event(kind: string, data?: Readonly<Record<string, unknown>>) {
            if (kind !== 'grant.relay.load40' || !data) return;
            emitted = true;
            const r = data as unknown as RelayLoad40Result;
            const original = r.runP95Ms;
            if (variant === 'agree') {
              const scalarOnly = { ...r, runP95Ms: original + 1 };
              const scalarResult = evaluateRelayLoad40(scalarOnly);
              if (scalarOnly.runLatencyMs.p95 !== original || scalarOnly.latencyByKindMs.run.p95 !== original ||
                  scalarOnly.runP95Ms !== original + 1 || scalarResult.ok || scalarResult.reason !== 'relay-load-40' || !scalarResult.diff.includes('run-latency=')) {
                failures.push(`C1 scalar-only: expected only runP95Ms increased by 1 and refused as run-latency, observed p95=${JSON.stringify([scalarOnly.runP95Ms, scalarOnly.runLatencyMs.p95, scalarOnly.latencyByKindMs.run.p95])} outcome=${JSON.stringify(scalarResult)}`);
              }
            }
            // The product initially aliases these summaries. Detach them before changing one field.
            r.latencyByKindMs.run = { ...r.latencyByKindMs.run };
            if (variant === 'by-kind') r.latencyByKindMs.run.p95 = original + 1;
            if (variant === 'run-latency') r.runLatencyMs.p95 = original + 1;
            // Keep the scalar untouched, and move the other two equally: the scalar alone differs.
            if (variant === 'run-p95') {
              r.runLatencyMs.p95 = original + 1;
              r.latencyByKindMs.run.p95 = original + 1;
            }
            observed = [r.runP95Ms, r.runLatencyMs.p95, r.latencyByKindMs.run.p95];
          },
        };
        const outcome = await entrance.run({ ...ctx, universeRoot: join(ctx.universeRoot, variant), recorder });
        const expected = variant === 'agree';
        const [scalar, summary, byKind] = observed ?? [];
        const inputMatches = scalar !== undefined && summary !== undefined && byKind !== undefined && (
          variant === 'agree' ? scalar === summary && scalar === byKind :
          variant === 'by-kind' ? scalar === summary && byKind === scalar + 1 :
          variant === 'run-latency' ? scalar === byKind && summary === scalar + 1 :
          summary === byKind && summary === scalar + 1
        );
        const resultMatches = outcome.ok === expected && (expected || (!outcome.ok && outcome.reason === 'relay-load-40' && outcome.diff.includes('run-latency=')));
        if (!emitted || !inputMatches || !resultMatches) {
          failures.push(`${part} ${variant}: expected ${expected ? 'equal p95 values accepted' : 'one divergent p95 refused as run-latency'}, observed p95=${JSON.stringify(observed)} outcome=${JSON.stringify(outcome)} event=${emitted}`);
        }
        if (variant === 'by-kind' && (!emitted || !inputMatches || !resultMatches)) {
          failures.push(`U1 by-kind: expected shipped relay scene event and refusal for by-kind p95 alone increased by 1, observed p95=${JSON.stringify(observed)} outcome=${JSON.stringify(outcome)} event=${emitted}`);
        }
      } catch (error) {
        failures.push(`${part} ${variant}: expected relay scene outcome, observed ${String(error)}`);
        failures.push(`U1 ${variant}: expected shipped relay scene execution, observed ${String(error)}`);
      }
    }
    return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
  },
}];
