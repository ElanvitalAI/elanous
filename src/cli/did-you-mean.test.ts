import { describe, expect, test } from 'bun:test';
import {
  UnknownEntityError,
  loadDidYouMeanPolicy,
  lookupEntityWithSuggestions,
  resolveRegisteredEntityOrThrow,
} from './did-you-mean.js';

describe('ENTITY-NAME-DID-YOU-MEAN', () => {
  test('loads policy YAML with autoExecuteOnTypo=false and bounded suggestions', () => {
    const policy = loadDidYouMeanPolicy();
    expect(policy.cellId).toBe('ENTITY-NAME-DID-YOU-MEAN');
    expect(policy.autoExecuteOnTypo).toBe(false);
    expect(policy.supportedEntityKinds).toEqual(['seat', 'cell', 'model', 'plugin', 'pr']);
  });

  test('resolves exact seat/cell/plugin matches cleanly and refuses typos with suggestions', () => {
    const seats = ['SEAT-ALPHA', 'SEAT-BETA', 'SEAT-GAMMA', 'COORD-MAIN'];
    expect(resolveRegisteredEntityOrThrow('seat', 'SEAT-ALPHA', seats)).toBe('SEAT-ALPHA');

    const typo = lookupEntityWithSuggestions('seat', 'SEAT-ALPA', seats);
    expect(typo.found).toBe(false);
    expect(typo.autoExecuted).toBe(false);
    expect(typo.suggestions[0]).toBe('SEAT-ALPHA');
    expect(typo.suggestions).not.toContain('COORD-MAIN');
    expect(typo.message).toContain('혹시 이것?');
    expect(typo.message).toContain('SEAT-ALPHA');

    expect(() => resolveRegisteredEntityOrThrow('seat', 'SEAT-ALPA', seats)).toThrow(
      UnknownEntityError,
    );
  });

  test('suggests closest cell IDs and plugin names across separator/case typos without unrelated noise', () => {
    const cells = [
      'ENTITY-NAME-DID-YOU-MEAN',
      'CHAT-DUAL-CHANNEL-RECEIPTS',
      'CHAT-EVIDENCE-CARDS',
    ];
    const sepTypo = lookupEntityWithSuggestions('cell', 'entity_name_did_you_mean', cells);
    expect(sepTypo.found).toBe(false);
    expect(sepTypo.suggestions[0]).toBe('ENTITY-NAME-DID-YOU-MEAN');

    const wildlyOff = lookupEntityWithSuggestions('cell', 'ZZZZZ-UNRELATED-999', cells);
    expect(wildlyOff.found).toBe(false);
    expect(wildlyOff.suggestions).toEqual([]);
    expect(wildlyOff.message).toContain('not found in cell registry');
  });

  test('suggests close PR numbers and model identifiers without auto-executing', () => {
    const prs = ['41639', '41643', '41647', '41651'];
    const prTypo = lookupEntityWithSuggestions('pr', '41648', prs);
    expect(prTypo.found).toBe(false);
    expect(prTypo.autoExecuted).toBe(false);
    expect(prTypo.suggestions).toContain('41647');

    const models = ['fast-tier-v1', 'deep-tier-v2', 'budget-tier-v1'];
    const modelTypo = lookupEntityWithSuggestions('model', 'fast-teir-v1', models);
    expect(modelTypo.found).toBe(false);
    expect(modelTypo.suggestions).toEqual(['fast-tier-v1']);
  });
});
