import { keyRow, type Masks, type MediaRow } from './gen3d.js';

export function imageRows(masks: Masks): MediaRow[] {
  return [keyRow('higgsfield', masks.higgsfield, true)];
}
