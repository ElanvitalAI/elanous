import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { currentAddressOf } from '../../../kit/mail-door/addresses.js';
import { canonicalMessageAddress } from '../../../msg/msg-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');

function collectYamlFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectYamlFiles(full));
    } else if (/\.ya?ml$/u.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'MAIN-RED-HAND-STEWARD-NAME',
    title: 'Policy YAMLs use DSP instead of HAND-STEWARD and mail-door aliases resolve HAND-STEWARD to DSP',
    async run(ctx) {
      try {
        const graphsDir = join(REPO_ROOT, 'graphs');
        const yamlFiles = collectYamlFiles(graphsDir);
        const hits: string[] = [];
        for (const file of yamlFiles) {
          if (readFileSync(file, 'utf8').includes('HAND-STEWARD')) {
            hits.push(file.slice(REPO_ROOT.length + 1));
          }
        }
        assert.deepEqual(hits, [], `unexpected HAND-STEWARD references in graphs/: ${hits.join(', ')}`);

        const routingDoc = parse(
          readFileSync(join(REPO_ROOT, 'graphs/policies/question-routing.yaml'), 'utf8'),
        ) as { rules?: Array<{ owner?: string; secondary_owner?: string }> };
        const hasDspSecondary = (routingDoc.rules ?? []).some((r) => r.secondary_owner === 'DSP');
        assert.equal(hasDspSecondary, true, 'question-routing.yaml must route secondary_owner to DSP');

        const slotsDoc = parse(
          readFileSync(join(REPO_ROOT, 'graphs/policies/stage-slots.yaml'), 'utf8'),
        ) as { stages?: Record<string, { silence?: { owner?: string } }> };
        const hasDspSilence = Object.values(slotsDoc.stages ?? {}).some(
          (s) => s.silence?.owner === 'DSP',
        );
        assert.equal(hasDspSilence, true, 'stage-slots.yaml must route silence.owner to DSP');

        assert.equal(currentAddressOf('HAND-STEWARD'), 'DSP');
        assert.equal(canonicalMessageAddress('loop:dsp'), 'DSP');
        assert.equal(canonicalMessageAddress('loop:hand-steward'), 'DSP');

        ctx.recorder.event('main-red-hand-steward-name.verified', {
          scene: ctx.scenarioId,
          yamlFilesChecked: yamlFiles.length,
          resolvedAddress: 'DSP',
        });
        return { ok: true };
      } catch (error) {
        return simWorldFailure(error instanceof Error ? error.message : String(error));
      }
    },
  },
];
