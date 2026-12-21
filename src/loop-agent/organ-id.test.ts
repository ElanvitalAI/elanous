import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { elsLoopTabTitle, formerTitles, isSpaceCoordinator, leadName, organId } from './organ-id.js';

// LEAD-DISPLAY-NAME (대표 12-21 09:2x «표시 이름 원천 하나»): liaison-map `display` is the one display name · ids stay internal
test('every TC lead has one English display name without «-LEAD» · unique · TC and GUARDIAN are the starred space coordinators', () => {
  const map = parse(readFileSync(join(import.meta.dir, '../../graphs/policies/liaison-map.yaml'), 'utf8')) as { actors: Record<string, { up?: string; display?: string; space_coordinator?: boolean }> };
  const leads = ['BRD', 'DSP', 'FLEET-LEAD', 'REVIEW-LOOP', 'GATE-DESK', 'TRAIN-MANAGER', 'RELEASE-ROCKET', 'RUN-DOCTOR'];
  const names = leads.map(id => map.actors[id]!.display);
  expect(names).toEqual(['SUPPLY', 'DISPATCH', 'FLEET', 'REVIEW', 'GATE', 'LAND', 'RELEASE', 'RECOVERY']);
  for (const id of leads) { expect(map.actors[id]!.up).toBe('TC'); expect(leadName(id)).toBe(map.actors[id]!.display!); expect(elsLoopTabTitle(id)).toBe(map.actors[id]!.display!); }
  expect(Object.entries(map.actors).filter(([, a]) => a.space_coordinator).map(([id]) => id).sort()).toEqual(['GUARDIAN', 'TC']);
  expect(isSpaceCoordinator('TC')).toBe(true);
  expect(elsLoopTabTitle('TC')).toBe('⭐ TC');
});

test('old ids and «-LEAD» aliases resolve to the same actor and count as former titles', () => {
  expect(organId('LAND-LEAD')).toBe('TRAIN-MANAGER');
  expect(leadName('land-lead')).toBe('LAND');
  expect(formerTitles('TRAIN-MANAGER')).toEqual(['TRAIN-MANAGER', 'LAND-LEAD']);
  expect(formerTitles('PR-LEAD')).toEqual(['RUN-DOCTOR', 'RECOVERY-LEAD', 'PR', 'PR-LEAD']);
});

// GRD-SPACE-ORG-RENAME (대표 12-21 15:1x~15:3x · DECISIONS-OP.tsv): the guardian space GRD — GUARDIAN coordinates WATCH · DUTY · MEMORY · TRIGGER · HEAL
test('GRD: GUARDIAN is the starred coordinator · its sub-coordinators have one-word display names and climb to GUARDIAN · old ids still resolve', () => {
  const map = parse(readFileSync(join(import.meta.dir, '../../graphs/policies/liaison-map.yaml'), 'utf8')) as { actors: Record<string, { up?: string; display?: string; aliases?: string[] }> };
  const subs: Record<string, string> = { 'FED-AUDITOR': 'WATCH', ADMIN: 'DUTY', 'MEMORY-STEWARD': 'MEMORY', 'TRIGGER-STEWARD': 'TRIGGER', HEAL: 'HEAL' };
  for (const [id, name] of Object.entries(subs)) {
    expect(map.actors[id]!.display).toBe(name);
    expect(map.actors[id]!.up).toBe('GUARDIAN');
    expect(elsLoopTabTitle(id)).toBe(name);
    expect(organId(name)).toBe(id);
  }
  expect(map.actors.GUARDIAN!.up).toBe('OP');
  expect(map.actors.COS!.up).toBe('OP');
  expect(elsLoopTabTitle('GUARDIAN')).toBe('⭐ GUARDIAN');
  expect(formerTitles('FED-AUDITOR')).toEqual(['FED-AUDITOR', 'WATCH']);
});
