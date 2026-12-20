import { createHash } from 'node:crypto';

export function sceneAuthorId(cell: string, ref: string): string {
  return 'SCENE-AUTHOR-' + createHash('sha256').update(JSON.stringify([cell, ref])).digest('hex').slice(0, 24).toUpperCase();
}
