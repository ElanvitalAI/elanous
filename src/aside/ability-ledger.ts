/** Every ability of the Aside list gets a row, and a row without a green scene is never shown as yes. */
import type { AsideCapability } from './remote-targets.js';

/** The closed list this ledger mirrors; `validateAsideTargets` is the production authority for it. */
export const ASIDE_ABILITY_LIST: readonly AsideCapability[] = ['browser', 'repl', 'selection'];

export interface AsideAbilityRow {
  ability: AsideCapability;
  /** Our green scene that proves the elanous browser covers this Aside ability; null while unproven. */
  oursScene: string | null;
  /** true only when oursScene names a scene the caller reports green. */
  green: boolean;
  /** The only display flag; it must equal green — a row without a green scene is never shown as yes. */
  shownAsYes: boolean;
}

export type AsideAbilityLedger = readonly AsideAbilityRow[];

/** The proving scene is named here as data, never inferred from runtime state. */
const DECLARED_ROWS: readonly { ability: AsideCapability; oursScene: string | null }[] = [
  { ability: 'browser', oursScene: 'ASIDE-DOES-WHAT-OURS-CANNOT-YET' },
  { ability: 'repl', oursScene: null },
  { ability: 'selection', oursScene: null },
];

/**
 * greenScenes names the scenes that hold green (expect registry / sim receipt at the caller).
 * The invariant lives in one place: shownAsYes === green === (oursScene names a green scene).
 */
export function asideAbilityRows(greenScenes: ReadonlySet<string> = new Set()): AsideAbilityLedger {
  return DECLARED_ROWS.map(({ ability, oursScene }) => {
    const green = oursScene !== null && greenScenes.has(oursScene);
    return { ability, oursScene, green, shownAsYes: green };
  });
}

/** Consumers that render the ledger call this so a forged yes cannot reach a surface. */
export function assertYesBackedByGreen(rows: AsideAbilityLedger): void {
  for (const row of rows) {
    if (row.shownAsYes && !(row.oursScene !== null && row.green)) {
      throw new Error(`ability ${row.ability} shows yes without a green scene`);
    }
  }
}
