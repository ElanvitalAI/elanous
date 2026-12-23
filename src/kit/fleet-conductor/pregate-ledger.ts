export type PregateState = 'queued' | 'running' | 'pass' | 'merged' | 'red' | 'error' | 'handled' | 'closed';
export interface PregateRow {
  /** Fresh check after adoption on a foreign PR. Its owner retains the ready decision. */
  verifyOnly?: boolean;
  pr: number; cell: string | null; world: string | null; version: string | null; state: PregateState; tried: string[];
  host?: string; head?: string | null; startedAt?: string; requeues: number; why?: string; at: string; repairCell?: string; /** the repair is a cell of its board, not a goal the gate's answer made */ boardRepair?: true; timeoutRetry?: boolean;
  /** MISSION-AUTO-HARVEST: a harvested mission PR — on GREEN it rides hq-lane by the cell priority (never while stacked: it stays a
   *  draft until the parent lands) · `queued` / `evidenced` = what is written · `tries` = pass ticks that left a write undone */
  lane?: { priority: string; stackedOn?: number; openedStackedDraft?: true; readiedByHarvest?: true; queued?: true; evidenced?: true; tries?: number; /** the head `queued`/`evidenced` were written for */ head?: string };
}
