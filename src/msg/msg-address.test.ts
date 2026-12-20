import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  canonicalGroupAddress,
  canonicalMessageAddress,
  canonicalSeatId,
  derivedOrigin,
  deriveMessageFromKind,
} from './msg-address.js';
import { validateMessageEnvelope } from './msg-validation.js';
import type { Provenance } from '../provenance/provenance.js';

describe('msg-validation provenance', () => {
  test('imports Provenance as a type in the validator', () => {
    const source = readFileSync(fileURLToPath(new URL('./msg-validation.ts', import.meta.url)), 'utf8');
    expect(source).toMatch(/import\s+type\s*\{\s*Provenance\s*\}\s*from\s*['"]\.\.\/provenance\/provenance\.js['"]/);
  });

  test('accepts and freezes a valid Provenance on validateMessageEnvelope', () => {
    const provenance: Provenance = {
      universe: 'test',
      source: 'real',
      device: 'unit-test',
    };
    const envelope = validateMessageEnvelope({
      from: 'OP',
      to: 'TC',
      body: 'verify provenance import and freeze',
      provenance,
    });

    const validatedProvenance: Provenance | undefined = envelope.provenance;
    expect(validatedProvenance).toEqual(provenance);
    expect(Object.isFrozen(validatedProvenance)).toBe(true);
  });

  test('rejects invalid provenance on validateMessageEnvelope', () => {
    expect(() =>
      validateMessageEnvelope({
        from: 'OP',
        to: 'TC',
        body: 'invalid provenance payload',
        provenance: { universe: 'test', source: 'bogus' },
      }),
    ).toThrow('invalid message provenance');
  });
});

describe('msg-address', () => {
  test('normalizes seats, groups, and loop addresses', () => {
    expect(canonicalSeatId('coo')).toBe('OP');
    expect(canonicalMessageAddress('seat:cto')).toBe('TC');
    expect(canonicalGroupAddress('ops')).toBe('group:ops');
    expect(deriveMessageFromKind('OP')).toBe('agent');
    expect(derivedOrigin('OP')).toEqual({ kind: 'agent', seat: 'OP' });
  });
});
