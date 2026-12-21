// The stage meter's file locations — no top-level await here, so require() callers (council-node · stage-jam · terrain)
// may load it (MAIN-RED 12-21: node.ts's `if (import.meta.main) await …` made `bun build src/index.ts` refuse the require chain).
import { join } from 'node:path';

export const stageMeterHome = (root: string): string => join(root, 'stage-meter');
export const stageMeterLogPath = (root: string): string => join(stageMeterHome(root), 'observations.jsonl');
/** The repo-relative log path the organ view and evidence refs name (relative to the state root). */
export const STAGE_METER_LOG = 'stage-meter/observations.jsonl';
