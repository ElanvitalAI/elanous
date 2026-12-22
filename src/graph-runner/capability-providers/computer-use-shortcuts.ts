// Observation: the ordinary supervisor and screen ledgers record the emitted hotkey.
// Judgment: only the trusted target input engine supplies the OS; YAML owns the catalog.
// Recovery: unknown OS or invalid catalog supplies no shortcut advice; normal planning remains available.
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

type Fields = Record<string, unknown>;
const record = (value: unknown): value is Fields => !!value && typeof value === 'object' && !Array.isArray(value);

export function keyboardShortcutPlan(platform: unknown) {
  if (platform !== 'win32' && platform !== 'darwin') return undefined;
  const policy: unknown = parse(readFileSync(new URL('../../../graphs/policies/computer-use-shortcuts.yaml', import.meta.url), 'utf8'));
  if (!record(policy) || typeof policy.instruction !== 'string' || !policy.instruction.trim() || !record(policy.actions))
    return undefined;
  const actions = Object.entries(policy.actions).flatMap(([id, action]) => {
    if (!/^[a-z]+(?:-[a-z]+)*$/.test(id) || !record(action) || typeof action.label !== 'string') return [];
    const chord = action[platform];
    // Clamp policy input to one modifier and one letter; no multi-command or raw text injection.
    if (typeof chord !== 'string' || !/^(?:ctrl|cmd)\+[a-z]$/.test(chord)) return [];
    return [{ id, label: action.label, line: `hotkey ${chord}` }];
  });
  return actions.length ? { instruction: policy.instruction, actions } : undefined;
}
