// HARNESS-TO-GRAPH-COMPLETE slice 3b — every shipped supervisor definition loads into ONE registry with no final-actor
// conflict, and run-doctor is the only primary over the run-health graphs (run-supervisor is demoted: it observes).
// Expected values are literals (rule 11).
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSupervisorDefinitionsFromFiles, parseSupervisorDefinitionYaml } from './definition-loader.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const FILES = [
  'graphs/loops/autopsy.loop.yaml', 'graphs/loops/dispatch.loop.yaml', 'graphs/loops/review-guard.loop.yaml',
  'graphs/loops/run-doctor.loop.yaml', 'graphs/loops/run-supervisor.loop.yaml', 'graphs/loops/train-manager.loop.yaml',
  'graphs/release/rla/loop.yaml', 'graphs/supervisors/heal.supervisor.yaml', 'graphs/supervisors/macrophage.supervisor.yaml',
  'graphs/supervisors/silence.supervisor.yaml',
];

describe('one supervisor per signal and per run-health graph', () => {
  test('all ten definitions load together with 0 conflicts', () => {
    const loaded = loadSupervisorDefinitionsFromFiles(FILES.map((f) => resolve(REPO_ROOT, f)));
    expect(loaded.errors).toEqual([]);
    expect(loaded.registry?.finalActorBySignal.get('run.stalled')).toBe('loop:run-doctor@1');
    expect(loaded.registry?.finalActorBySignal.get('run.failed')).toBe('loop:heal-loop@1');
  });

  test('run-supervisor-agent has exactly one primary: run-doctor', () => {
    const primaries = FILES.flatMap((file) => {
      const d = parseSupervisorDefinitionYaml(readFileSync(resolve(REPO_ROOT, file), 'utf8'), file).definition!;
      return d.role === 'primary' && d.supervises.includes('run-supervisor-agent') ? [d.ref] : [];
    });
    expect(primaries).toEqual(['loop:run-doctor@1']);
  });
});
