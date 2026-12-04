import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { personaPromptForChat } from './daemon-runtime.js';
import type { PersonaProfile } from '../persona/types.js';

const runtime = readFileSync(new URL('./daemon-runtime.ts', import.meta.url), 'utf8');

test('daemon runtime uses a leaf cwd contract and does not eagerly import persona-answer', () => {
  const contract = readFileSync(new URL('./daemon-runtime-contract.ts', import.meta.url), 'utf8');
  expect(contract).toMatch(/^import type \{ LLMMessage \} from '\.\.\/llm\/types\.js';/);
  expect(contract).not.toMatch(/\b(?:require|export\s+\*)\b|daemon-runtime\.js/);
  expect(runtime).toMatch(/import type \{[^}]*DaemonToolCwdOptions[^}]*\} from '\.\/daemon-runtime-contract\.js'/);
  expect(runtime).not.toMatch(/import\s+\{[^}]*\}\s+from '\.\.\/intake-plane\/persona-answer\.js'/s);
  expect(runtime).toContain("await import('../intake-plane/persona-answer.js')");
  const opts = readFileSync(new URL('../nexus/api/meta-api-opts.ts', import.meta.url), 'utf8');
  expect(opts).toContain("import type { DaemonApiHistory } from '../../boot/daemon-runtime-contract.js'");
  expect(opts).not.toContain("from '../../boot/daemon-runtime.js'");
});

test('persona lookup skips invalid input, forwards the id, and propagates loading errors', async () => {
  const calls: string[] = [];
  const profile = { personaId: 'mira', displayName: 'Mira', systemPrompt: 'hello' } as PersonaProfile;
  const deps = {
    load: async () => { calls.push('load'); },
    registry: () => ({ list: () => [profile], get: (id: string) => { calls.push(id); return id === 'mira' ? profile : undefined; } }),
  };
  expect(await personaPromptForChat(' ', deps)).toBeUndefined();
  expect(calls).toEqual([]);
  expect(await personaPromptForChat('mira', deps)).toBe('hello');
  expect(calls).toEqual(['load', 'mira']);
  const failure = new Error('load failed');
  await expect(personaPromptForChat('mira', { ...deps, load: async () => { throw failure; } })).rejects.toBe(failure);
});
