/**
 * EVERY-ASIDE-ABILITY-HAS-OURS — Aside browser abilities mapped to the commands our application provides.
 * Any row that names a command the application does not provide is refused with the name of the row.
 */
export interface AsideAbilityRow {
  readonly name: string;
  readonly command: string;
}

export const ASIDE_ABILITY_ROWS: readonly AsideAbilityRow[] = Object.freeze([
  { name: 'open', command: 'open' },
  { name: 'snapshot', command: 'snapshot' },
  { name: 'screenshot', command: 'screenshot' },
  { name: 'click', command: 'click' },
  { name: 'type', command: 'type' },
  { name: 'fill-form', command: 'fill_form' },
  { name: 'select', command: 'select_option' },
  { name: 'upload', command: 'upload' },
  { name: 'wait', command: 'wait' },
  { name: 'scroll', command: 'scroll' },
  { name: 'eval', command: 'evaluate' },
  { name: 'steps', command: 'steps' },
  { name: 'handoff', command: 'handoff' },
  { name: 'takeover', command: 'takeover' },
  { name: 'import-session', command: 'import_session' },
  { name: 'fill-credential', command: 'fill_credential' },
  { name: 'fill-otp', command: 'fill_otp' },
  { name: 'oauth', command: 'oauth' },
  { name: 'print-pdf', command: 'print_pdf' },
  { name: 'recipe', command: 'recipe' },
]);

/** Validate that every aside ability row names a command the application actually provides. */
export function validateAsideAbilityRows(
  rows: readonly AsideAbilityRow[],
  availableCommands: ReadonlySet<string>,
): readonly AsideAbilityRow[] {
  if (!Array.isArray(rows)) {
    throw new Error('Aside ability rows must be a list.');
  }
  const seen = new Set<string>();
  for (const row of rows) {
    if (!row || typeof row !== 'object' || typeof row.name !== 'string' || !row.name.trim()) {
      throw new Error('Aside ability row is missing a name.');
    }
    const name = row.name.trim();
    if (seen.has(name)) {
      throw new Error(`Duplicate aside ability row: ${name}`);
    }
    seen.add(name);
    if (typeof row.command !== 'string' || !row.command.trim()) {
      throw new Error(`Aside ability row "${name}" names a command the application does not provide: ${String(row.command ?? '')}`);
    }
    if (!availableCommands.has(row.command)) {
      throw new Error(`Aside ability row "${name}" names a command the application does not provide: ${row.command}`);
    }
  }
  return rows;
}
