import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installCodexOwnerTestWorld } from './fixtures/codex-owner-test-world.js';
import { debug } from '../src/debug/log.js';
import { codexOAuthAvailable } from '../src/llm.js';

test('remote login availability does not record an account rotation', () => {
  const root = mkdtempSync(join(tmpdir(), 'codex-probe-'));
  const restore = installCodexOwnerTestWorld(root, 'mirror');
  const oldMode = process.env.ELANOUS_LLM_MODE;
  process.env.ELANOUS_LLM_MODE = 'real';
  const log = debug.log;
  const rotations: string[] = [];
  debug.log = function(category, event, ...rest) {
    if (category === 'oauth.codex-account' && event === 'rotation') rotations.push(event);
    return log.call(this, category, event, ...rest);
  };
  try {
    expect(codexOAuthAvailable()).toBe(true);
    expect(codexOAuthAvailable()).toBe(true);
    expect(rotations).toEqual([]);
  } finally {
    debug.log = log;
    if (oldMode === undefined) delete process.env.ELANOUS_LLM_MODE; else process.env.ELANOUS_LLM_MODE = oldMode;
    restore(); rmSync(root, { recursive: true, force: true });
  }
});
