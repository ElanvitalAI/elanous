import { loadJudLoopE4Policy } from './index.js';
import { appendOnce } from '../../msg/append-once.js';
import type { MsgStore } from '../../msg/msg-store.js';

export interface MissingScene {
  cell: string;
  head: string;
  path?: string;
  sent?: boolean;
  wasPresent?: boolean;
}

// Only repo-relative test filters or SimKit modules can reopen a hold. Never stat an arbitrary child-supplied path.
export function scenePath(text: string): string | undefined {
  const path = /(?:^|[\s"'=])(?:\.\/)?((?:src\/ux-sim\/sim-world\/[\w./-]+|[\w./-]+\.(?:test|spec))\.[cm]?[jt]sx?)\b/u.exec(text)?.[1];
  return path && !path.startsWith('/') && !path.split('/').includes('..') ? path : undefined;
}

export function missingScene(output: string): { path?: string } | null {
  const policy = loadJudLoopE4Policy().sceneMissing;
  for (const line of output.split('\n')) {
    // A missing dependency imported *from* a test is a real failure in an existing scene.
    const path = scenePath(line.split(/\s+from\s+/iu, 1)[0]!);
    if (policy.noMatch.test(line) || (path && policy.missingPath.test(line))) return path ? { path } : {};
  }
  return null;
}

export function requestScene(store: MsgStore, from: string, row: MissingScene): void {
  const key = `scene-missing:${row.cell}@${row.head}`;
  appendOnce(store, key, () => ({
    from, to: loadJudLoopE4Policy().sceneMissing.supplySeat, kind: 'request', intent: 'request',
    refs: [key, `cell:${row.cell}`],
    body: `[scene-missing] ${row.cell}@${row.head} — supply and register ${row.path ?? `GOAL-${row.cell}-PROOF`} as a hand cell. E4 resumes when the scene appears or the head changes.`,
  }));
}
