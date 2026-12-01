import { describe, expect, test } from 'bun:test';
import {
  TerminalVocabCollisionError,
  compileTerminalVocab,
  isDeclaredTerminal,
  loadTerminalVocabPolicy,
  resolveTerminalAlias,
} from './terminal-vocab.js';

describe('GRAPH-VOCAB-TERMINAL', () => {
  test('loads declarative terminal vocab YAML and resolves default aliases across all classes', () => {
    const policy = loadTerminalVocabPolicy();
    expect(policy.cellId).toBe('GRAPH-VOCAB-TERMINAL');
    expect(policy.rejectUnknownTerminal).toBe(true);

    const vocab = compileTerminalVocab(undefined, policy);
    const rSuccess = resolveTerminalAlias('LANDED', vocab);
    expect(rSuccess.ok).toBe(true);
    if (rSuccess.ok) expect(rSuccess.canonical).toBe('success');

    const rHuman = resolveTerminalAlias('needs-human', vocab);
    expect(rHuman.ok).toBe(true);
    if (rHuman.ok) expect(rHuman.canonical).toBe('human');

    const rSkip = resolveTerminalAlias('waived', vocab);
    expect(rSkip.ok).toBe(true);
    if (rSkip.ok) expect(rSkip.canonical).toBe('skipped');
  });

  test('merges graph-level vocab declarations and rejects unknown aliases fail-closed', () => {
    const vocab = compileTerminalVocab({
      terminals: {
        success: ['shipped-green'],
        skipped: ['parked'],
      },
    });

    const custom = resolveTerminalAlias('shipped-green', vocab);
    expect(custom.ok).toBe(true);
    if (custom.ok) {
      expect(custom.canonical).toBe('success');
      expect(custom.source).toBe('graph_vocab');
    }

    const unknown = resolveTerminalAlias('mystery-status', vocab);
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.code).toBe('unknown_terminal_alias');
    expect(isDeclaredTerminal('mystery-status', vocab)).toBe(false);
    expect(isDeclaredTerminal('parked', vocab)).toBe(true);
  });

  test('rejects conflicting alias mappings across two canonical classes fail-closed', () => {
    expect(() =>
      compileTerminalVocab({
        terminals: {
          failure: ['ok'],
        },
      }),
    ).toThrow(TerminalVocabCollisionError);
  });
});
