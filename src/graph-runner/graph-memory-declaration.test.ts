import { describe, expect, test } from 'bun:test';
import { parseGraphMemoryDeclaration } from './graph-memory-declaration.js';
import { parseGraphMemoryDeclaration as parseFromMemoryStore } from './graph-memory.js';

describe('graph memory declaration boundary', () => {
  test('the store re-exports the same parser used by graph documents', () => {
    expect(parseFromMemoryStore).toBe(parseGraphMemoryDeclaration);
    expect(parseGraphMemoryDeclaration({ action: 'read', read: ['instance', 'template'] }))
      .toEqual({ action: 'read', read: ['instance', 'template'] });
    expect(parseGraphMemoryDeclaration({ action: 'promote', promote: { to: 'global', validationNode: 'validate', approvalNode: 'approve' } }))
      .toEqual({ action: 'promote', promote: { to: 'global', validationNode: 'validate', approvalNode: 'approve' } });
  });

  test('still rejects direct global writes and unapproved global promotion', () => {
    expect(() => parseGraphMemoryDeclaration({ action: 'write', write: 'global' })).toThrow();
    expect(() => parseGraphMemoryDeclaration({ action: 'promote', promote: { to: 'global', validationNode: 'validate' } })).toThrow();
  });
});
