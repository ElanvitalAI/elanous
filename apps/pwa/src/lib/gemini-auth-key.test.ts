// Gemini keys made since 2026-05 start with «AQ.»: the setup field refused them and a note given to a chat showed them. Invented key.
import { expect, test } from 'bun:test';
import { validateApiKey } from '@/components/ui/api-key-field';
import { maskSecrets } from './local-note-attach';

const key = 'AQ.Ab8RN6' + 'InventedKey0_x-'.repeat(3);

test('the setup field takes both shapes of a Gemini key and names both when it refuses', () => {
  const gemini = { prefix: ['AQ.', 'AIza'] };
  expect(validateApiKey(key, gemini).ok).toBe(true);
  expect(validateApiKey('AIza' + 'x'.repeat(35), gemini).ok).toBe(true);
  expect(validateApiKey('sk-' + 'x'.repeat(40), gemini)).toMatchObject({ ok: false, values: { start: 'AQ." / "AIza' } });
  expect(validateApiKey(key, { prefix: [] }).ok).toBe(true);
});

test('a note given to a chat does not show the key, and plain words stay', () => {
  expect(JSON.stringify(maskSecrets(`my key ${key} here`))).not.toContain('Ab8RN6');
  expect(JSON.stringify(maskSecrets('see docs/FAQ.md'))).toContain('see docs/FAQ.md');
});
