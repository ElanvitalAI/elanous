export type PregateState = 'queued' | 'running' | 'pass' | 'merged' | 'red' | 'error' | 'handled' | 'closed';
export interface PregateRow {
  /** The body handed this work over without an answer about its types: it stays a draft until its own check answered them. */
  typesNotChecked?: true;
  /** Clock-stopped work is provisional until its goal-specific checks are verified. */
  clockGoal?: { id: string; head: string; branch: string; /** the pull request is on main: the checks run there */ merged?: true; started?: true; startedAt?: string; planKey?: string };
  /** Shared host reservation held until the goal check exits, even if the PR changes. */
  clockReservation?: { host: string; head: string; planKey: string; startedAt: string };
  /** Fresh check after adoption on a foreign PR. Its owner retains the ready decision. */
  verifyOnly?: boolean;
  /** How often its red could not be read: the server that kept it may be gone. */
  redUnread?: number;
  /** the head for which a red that could not be read was looked at once more */ redRereadHead?: string;
  /** When it was last measured again because its red could not be read: once a day. */
  redAgainAt?: string;
  /** A red refused only for its unknown board was measured once more. */
  unknownBoardRetried?: boolean;
  /** It ended «measured nothing» before that was asked again: measured once more. */
  unmeasuredRetried?: boolean;
  /** The head for which an unfinished/no-result check was already asked again once. */
  unfinishedAskedHead?: string;
  /** The time of the first shared list of open pull requests that did not have it. */
  goneSince?: number;
  /** Its install failed on this server although it changes no dependency; a second server that says the same makes it the pull request's. */
  installRed?: { host: string; head: string };
  pr: number; cell: string | null; world: string | null; version: string | null; state: PregateState; tried: string[];
  host?: string; head?: string | null; startedAt?: string; requeues: number; why?: string; at: string; repairCell?: string; /** the repair is a cell of its board, not a goal the gate's answer made */ boardRepair?: true; timeoutRetry?: boolean;
  /** MISSION-AUTO-HARVEST: a harvested mission PR — on GREEN it rides hq-lane by the cell priority (never while stacked: it stays a
   *  draft until the parent lands) · `queued` / `evidenced` = what is written · `tries` = pass ticks that left a write undone */
  lane?: { priority: string; stackedOn?: number; openedStackedDraft?: true; readiedByHarvest?: true; queued?: true; evidenced?: true; tries?: number; /** the head `queued`/`evidenced` were written for */ head?: string };
}
