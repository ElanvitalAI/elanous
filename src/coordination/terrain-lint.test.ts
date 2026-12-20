import { expect, test } from 'bun:test';
import { lintTerrain } from './terrain-lint.js';
import { loadTerrainInputs, REPO } from './terrain-live.js';
import type { TerrainInputs } from './terrain.js';

const shipped = (): TerrainInputs => loadTerrainInputs(REPO, null);

test('E4 — the shipped policies register every signal, door and organ the terrain names', () => {
  const lint = lintTerrain(shipped());
  expect(lint.errors).toEqual([]);
  // a registered capacity word off the pipeline order is a note, never an error
  expect(lint.notes.every(n => n.includes('off the pipeline order'))).toBe(true);
});

test('E4 — an unregistered signal domain, liaison, stage, owner or door is refused by name', () => {
  const base = shipped();
  const sig = base.council.signals[0]!;
  const [check] = Object.entries(base.doctorChecks).find(([, c]) => !!c.liaison)!;
  const ownerDomain = sig.domain;
  const broken: TerrainInputs = {
    ...base,
    council: {
      ...base.council,
      signals: [{ ...sig, domain: '없는-도메인' }, { ...sig, id: 'sim_lint_stage', stage: 'nowhere' }, ...base.council.signals.slice(1)],
      doctor_stage_map: { ...base.council.doctor_stage_map, sim_word: 'nowhere' },
    },
    doctorChecks: { ...base.doctorChecks, [check]: { ...base.doctorChecks[check]!, liaison: '없는-연락' } },
    domains: { ...base.domains, [ownerDomain]: { ...base.domains[ownerDomain]!, A: 'GHOST-ORGAN', action_rights: { commands: ['rm -rf /', 'eln work next'] } } },
  };
  const { errors } = lintTerrain(broken);
  expect(errors).toContain(`council signal ${sig.id}: domain 없는-도메인 is not a liaison-map rnr domain`);
  expect(errors).toContain('council signal sim_lint_stage: stage nowhere is not a council stage');
  expect(errors).toContain('doctor_stage_map sim_word → nowhere: not a council stage');
  expect(errors).toContain(`doctor check ${check}: liaison 없는-연락 is not a liaison-map rnr domain`);
  expect(errors).toContain(`rnr domain ${ownerDomain}: owner GHOST-ORGAN is not a liaison-map actor`);
  expect(errors).toContain(`rnr domain ${ownerDomain}: door «rm -rf /» is not an eln command`);
  expect(errors.some(e => e.includes('«eln work next»'))).toBe(false);
});
