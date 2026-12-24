import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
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

// An unmigrated home is an incomplete DSP rename. The only writes here are the old input;
// the new home and status response must be produced by the shipped CLI.
function statusFromOldHome(universeRoot: string, row: string): void {
  const root = mkdtempSync(join(universeRoot, `dsp-${row}-`));
  const oldHome = join(root, 'loop-agents', 'hand-steward');
  const newHome = join(root, 'loop-agents', 'dsp');
  mkdirSync(oldHome, { recursive: true });
  writeFileSync(join(oldHome, 'state.json'), JSON.stringify({ ticks: 4321, lastTickAt: '2026-12-01T01:40:00.000Z' }));
  const run = spawnElanousSync(['loop', 'agent', 'dsp', 'status', '--json'], {
    stateDir: root, cwd: REPO_ROOT, encoding: 'utf8', timeout: 60_000,
    env: { ...process.env, HOME: root, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit' },
  });
  if (run.status !== 0) throw new Error(`${row} DSP status expected exit 0, observed ${run.status ?? 'none'}.\n${run.stderr ?? ''}`);
  let response: { id?: unknown; ticks?: unknown; level?: { level?: unknown } };
  try { response = JSON.parse(String(run.stdout)); }
  catch { throw new Error(`${row} DSP status expected a JSON response, observed ${JSON.stringify(run.stdout)}.`); }
  const observed = { id: response.id, ticks: response.ticks, level: response.level?.level, oldHome: existsSync(oldHome), newHome: existsSync(newHome) };
  const expected = { id: 'dsp', ticks: 4321, level: 'live', oldHome: false, newHome: true };
  if (JSON.stringify(observed) !== JSON.stringify(expected)) {
    throw new Error(`${row} DSP status expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}.`);
  }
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

        // C1 is the entire shipped regression, including first-open migration and reverse lookup.
        const regression = spawnSync(process.execPath, ['test', 'src/loop-agent/dsp-rename.test.ts'], {
          cwd: REPO_ROOT, encoding: 'utf8', timeout: 60_000,
        });
        const output = `${regression.stdout ?? ''}\n${regression.stderr ?? ''}`;
        const failures = output.match(/(?:^|\n)\s*(\d+) fail\b/u)?.[1] ?? 'unreported';
        if (regression.status !== 0 || failures !== '0') {
          throw new Error(`DSP rename regression expected exit 0 and 0 failures, observed exit ${regression.status ?? 'none'} and ${failures} failures.\n${output}${regression.error ? `\n${regression.error.message}` : ''}`);
        }

        // E1: a real CLI response corrects an incomplete old-home input.
        statusFromOldHome(ctx.universeRoot, 'E1');
        // U1: an independent synthetic old-home event traverses the same live CLI, not shadow.
        statusFromOldHome(ctx.universeRoot, 'U1');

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
