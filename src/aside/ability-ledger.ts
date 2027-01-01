/** Every ability of the Aside list gets a row, and a row without a green scene is never shown as yes. */
import type { AsideCapability } from './remote-targets.js';

/** The closed list this ledger mirrors; `validateAsideTargets` is the production authority for it. */
export const ASIDE_ABILITY_LIST: readonly AsideCapability[] = ['browser', 'repl', 'selection'];

export interface AsideAbilityRow {
  /** Stable human-facing row name. It is included in refusal errors. */
  name: string;
  ability: AsideCapability;
  /** The project command that supplies this ability. */
  command: string;
  /** Our green scene that proves the elanous browser covers this Aside ability; null while unproven. */
  oursScene: string | null;
  /** true only when oursScene names a scene the caller reports green. */
  green: boolean;
  /** The only display flag; it must equal green — a row without a green scene is never shown as yes. */
  shownAsYes: boolean;
}

export type AsideAbilityLedger = readonly AsideAbilityRow[];

/** Commands wired by this project for the three Aside ability rows. */
export const ASIDE_ABILITY_COMMANDS: Readonly<Record<AsideCapability, string>> = Object.freeze({
  browser: 'desktop_browser_steps',
  repl: 'aside.repl',
  selection: 'elanous_aside_selection',
});

export interface AsideAbilityCommandRow {
  name: string;
  command: string;
}

/** Refuse rows whose command is not in the project's available-command inventory. */
export function validateAsideAbilityCommands(
  rows: readonly AsideAbilityCommandRow[],
  availableCommands: ReadonlySet<string> = new Set(Object.values(ASIDE_ABILITY_COMMANDS)),
): void {
  for (const row of rows) {
    if (!availableCommands.has(row.command)) {
      throw new Error(`Aside ability row "${row.name}" names unavailable command "${row.command}"`);
    }
  }
}

/** The proving scene and command are named here as data, never inferred from runtime state. */
const DECLARED_ROWS: readonly { ability: AsideCapability; command: string; oursScene: string | null }[] = [
  { ability: 'browser', command: ASIDE_ABILITY_COMMANDS.browser, oursScene: 'ASIDE-DOES-WHAT-OURS-CANNOT-YET' },
  { ability: 'repl', command: ASIDE_ABILITY_COMMANDS.repl, oursScene: null },
  { ability: 'selection', command: ASIDE_ABILITY_COMMANDS.selection, oursScene: null },
];

/**
 * greenScenes names the scenes that hold green (expect registry / sim receipt at the caller).
 * The invariant lives in one place: shownAsYes === green === (oursScene names a green scene).
 */
export function asideAbilityRows(greenScenes: ReadonlySet<string> = new Set()): AsideAbilityLedger {
  validateAsideAbilityCommands(DECLARED_ROWS.map(({ ability, command }) => ({ name: ability, command })));
  return DECLARED_ROWS.map(({ ability, command, oursScene }) => {
    const green = oursScene !== null && greenScenes.has(oursScene);
    // Keep the original enumerable row shape for existing scene and JSON consumers.
    // The command metadata remains directly accessible to the validation path.
    return Object.defineProperties({ ability, oursScene, green, shownAsYes: green }, {
      name: { value: ability, enumerable: false },
      command: { value: command, enumerable: false },
    }) as AsideAbilityRow;
  });
}

/** Consumers that render the ledger call this so a forged yes cannot reach a surface. */
export function assertYesBackedByGreen(rows: readonly (Omit<AsideAbilityRow, 'name' | 'command'> & Partial<Pick<AsideAbilityRow, 'name' | 'command'>>)[]): void {
  for (const row of rows) {
    if (row.shownAsYes && !(row.oursScene !== null && row.green)) {
      throw new Error(`ability ${row.ability} shows yes without a green scene`);
    }
  }
}
