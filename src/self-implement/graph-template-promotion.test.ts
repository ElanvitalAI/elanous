import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { oldFormText } from '../graph-v2/graph-document.js';
import { proposeGraphTemplatePromotion, rollbackGraphTemplatePromotion } from './graph-template-promotion.js';

const shipped = join(import.meta.dir, '../../graphs/research-loop.yaml');
const currentSource = oldFormText(readFileSync(shipped, 'utf8'), shipped);
const candidateSource = currentSource.replace('version: 5', 'version: 6');
const proposal = () => proposeGraphTemplatePromotion({ currentSource, candidateSource, reason: 'reviewed adaptation', evidenceRunIds: ['run-1', 'run-2'] });

describe('graph template promotion and rollback', () => {
  test('creates a pinned reversible review artifact without modifying either source', () => {
    const result = proposal();
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.errors.join(', '));
    expect(result.promotion.graphId).toBe('research-loop');
    expect(result.promotion.evidenceRunIds).toEqual(['run-1', 'run-2']);
    expect(rollbackGraphTemplatePromotion(candidateSource, result.promotion)).toEqual({ ok: true, source: currentSource });
  });

  test('rejects invalid YAML, changed identity, stale version and missing evidence', () => {
    for (const candidate of ['not: [yaml', candidateSource.replace('research-loop', 'other-loop'), currentSource]) {
      expect(proposeGraphTemplatePromotion({ currentSource, candidateSource: candidate, reason: 'review', evidenceRunIds: ['run-1'] }).ok).toBe(false);
    }
    expect(proposeGraphTemplatePromotion({ currentSource, candidateSource, reason: ' ', evidenceRunIds: [] }).ok).toBe(false);
  });

  test('rejects evidence identifiers with surrounding whitespace, including disguised duplicates', () => {
    expect(proposeGraphTemplatePromotion({ currentSource, candidateSource, reason: 'review', evidenceRunIds: ['run-1', ' run-1 '] }).ok).toBe(false);
    expect(proposeGraphTemplatePromotion({ currentSource, candidateSource, reason: 'review', evidenceRunIds: ['run-1 '] }).ok).toBe(false);
  });

  test('fails closed on malformed proposal and rollback inputs', () => {
    const result = proposal();
    if (!result.ok) throw new Error(result.errors.join(', '));
    expect(proposeGraphTemplatePromotion({ currentSource, candidateSource, reason: null as unknown as string, evidenceRunIds: ['run-1'] }).ok).toBe(false);
    expect(rollbackGraphTemplatePromotion(candidateSource, { ...result.promotion, previousSource: undefined as unknown as string }).ok).toBe(false);
    expect(rollbackGraphTemplatePromotion(candidateSource, null as unknown as typeof result.promotion).ok).toBe(false);
    expect(rollbackGraphTemplatePromotion(undefined as unknown as string, result.promotion).ok).toBe(false);
  });

  test('refuses rollback after intervening edits or receipt tampering', () => {
    const result = proposal();
    if (!result.ok) throw new Error(result.errors.join(', '));
    expect(rollbackGraphTemplatePromotion(candidateSource + '\n# later edit\n', result.promotion).ok).toBe(false);
    expect(rollbackGraphTemplatePromotion(candidateSource, { ...result.promotion, previousSource: currentSource + '\n# forged\n' }).ok).toBe(false);
  });
});
