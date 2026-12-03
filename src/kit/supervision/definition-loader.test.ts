import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildSupervisorRegistry,
  loadSupervisorDefinitionsFromFiles,
  parseSupervisorDefinitionYaml,
  validateSupervisorDefinitionV1,
} from './definition-loader.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

describe('SUPERVISOR-DEF-V1 (elanous.dev/supervisor/v1 loader, schema validation, single-final-actor conflict refusal)', () => {
  test('loads all 5 core supervisor definitions (rla, macrophage, heal, silence, run-doctor) with 0 conflicts', () => {
    const paths = [
      resolve(REPO_ROOT, 'graphs/release/rla/loop.yaml'),
      resolve(REPO_ROOT, 'graphs/supervisors/macrophage.supervisor.yaml'),
      resolve(REPO_ROOT, 'graphs/supervisors/heal.supervisor.yaml'),
      resolve(REPO_ROOT, 'graphs/supervisors/silence.supervisor.yaml'),
      resolve(REPO_ROOT, 'graphs/loops/run-doctor.loop.yaml'),
    ];
    const loaded = loadSupervisorDefinitionsFromFiles(paths);
    expect(loaded.errors).toEqual([]);
    expect(loaded.ok).toBe(true);
    expect(loaded.registry?.definitions).toHaveLength(5);
    expect(loaded.registry?.finalActorBySignal.get('gate.verdict')).toBe('loop:rla@1');
    expect(loaded.registry?.finalActorBySignal.get('residue.found')).toBe('loop:macrophage@1');
    expect(loaded.registry?.finalActorBySignal.get('run.failed')).toBe('loop:heal-loop@1');
    expect(loaded.registry?.finalActorBySignal.get('seat.silent')).toBe('loop:silence-watch@1');
    expect(loaded.registry?.finalActorBySignal.get('run.stalled')).toBe('loop:run-doctor@1');
  });

  test('refuses registering two supervisors claiming actor=final on the same signal', () => {
    const first = parseSupervisorDefinitionYaml(
      `
apiVersion: elanous.dev/supervisor/v1
kind: supervisor
ref: 'loop:alpha@1'
role: primary
supervises: [alpha]
signals:
  - { signal: run.failed, actor: final }
authority: [repair]
reportsTo: 'loop:coordinator@1'
escalation: { to: 'loop:coordinator@1', silenceAfter: PT15M }
memory:
  instance: { read: true, write: true, promote: none, retention: P7D }
  template: { read: true, write: none, promote: none, retention: P30D }
  global: { read: card-bound-only, write: none, promote: none }
  provenance: required
`,
      'alpha.yaml',
    );
    const second = parseSupervisorDefinitionYaml(
      `
apiVersion: elanous.dev/supervisor/v1
kind: supervisor
ref: 'loop:beta@1'
role: primary
supervises: [beta]
signals:
  - { signal: run.failed, actor: final }
authority: [repair]
reportsTo: 'loop:coordinator@1'
escalation: { to: 'loop:coordinator@1', silenceAfter: PT15M }
memory:
  instance: { read: true, write: true, promote: none, retention: P7D }
  template: { read: true, write: none, promote: none, retention: P30D }
  global: { read: card-bound-only, write: none, promote: none }
  provenance: required
`,
      'beta.yaml',
    );
    expect(first.errors).toEqual([]);
    expect(second.errors).toEqual([]);

    const built = buildSupervisorRegistry([
      { label: 'alpha.yaml', definition: first.definition! },
      { label: 'beta.yaml', definition: second.definition! },
    ]);
    expect(built.ok).toBe(false);
    expect(built.registry).toBeNull();
    expect(built.errors[0]).toContain("final-actor conflict for signal 'run.failed'");
  });

  test('rejects observers declaring execution authority or missing GRAPH-MEMORY-SCOPES provenance', () => {
    const badObserver = validateSupervisorDefinitionV1(
      {
        apiVersion: 'elanous.dev/supervisor/v1',
        kind: 'supervisor',
        ref: 'loop:auditor@1',
        role: 'observer',
        supervises: ['release-loop'],
        signals: [{ signal: 'run.failed', actor: 'observer' }],
        authority: ['repair'],
        reportsTo: 'loop:coordinator@1',
        escalation: { to: 'loop:coordinator@1', silenceAfter: 'PT10M' },
        memory: {
          instance: { read: true, write: false, promote: 'none' },
          template: { read: true, write: 'none', promote: 'none' },
          global: { read: 'card-bound-only', write: 'none', promote: 'none' },
          provenance: 'optional',
        },
      },
      'bad-observer.yaml',
    );
    expect(badObserver.definition).toBeNull();
    expect(badObserver.errors.some((e) => e.includes('observer role cannot declare execution authority'))).toBe(true);
    expect(badObserver.errors.some((e) => e.includes('GRAPH-MEMORY-SCOPES'))).toBe(true);
  });

  test('HARNESS-TO-GRAPH-COMPLETE 2b — the harness graph ta-journey has exactly one primary supervisor: run-doctor', () => {
    const files = [
      'graphs/loops/autopsy.loop.yaml', 'graphs/loops/dispatch.loop.yaml', 'graphs/loops/review-guard.loop.yaml',
      'graphs/loops/run-doctor.loop.yaml', 'graphs/loops/run-supervisor.loop.yaml', 'graphs/loops/train-manager.loop.yaml',
      'graphs/release/rla/loop.yaml', 'graphs/supervisors/heal.supervisor.yaml', 'graphs/supervisors/macrophage.supervisor.yaml',
      'graphs/supervisors/silence.supervisor.yaml',
    ];
    const primaries = files.flatMap((file) => {
      const parsed = parseSupervisorDefinitionYaml(readFileSync(resolve(REPO_ROOT, file), 'utf8'), file);
      expect(parsed.errors).toEqual([]);
      const d = parsed.definition!;
      return d.role === 'primary' && d.supervises.includes('ta-journey') ? [d.ref] : [];
    });
    expect(primaries).toEqual(['loop:run-doctor@1']);
    const heal = parseSupervisorDefinitionYaml(readFileSync(resolve(REPO_ROOT, 'graphs/supervisors/heal.supervisor.yaml'), 'utf8')).definition!;
    expect(heal.supervises).toEqual(['heal-loop']);
  });
});
