import { imageRows } from './image.js';
import type { Masks, MediaRow } from './gen3d.js';

export function videoRows(masks: Masks, connected: boolean): MediaRow[] {
  const [image] = imageRows(masks);
  return [
    connected ? { ...image!, status: 'connected' } : image!,
    { provider: 'elevenlabs', status: 'soon', editable: false },
  ];
}
