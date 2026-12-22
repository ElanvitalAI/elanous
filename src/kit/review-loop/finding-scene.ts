/**
 * REVIEW-FINDING-SCENE — a fixed core finding names a scene that exists.
 *
 * S: 12-22 13:20 KST — about 90 landed cells had a WARN/PASS review and all contract scenes registered, yet no signature: their «fixed»
 *    core findings named a scene nobody ever wrote (`member-session-swap`) or none. The signing rule asks that scene to pass.
 * C: the first review invents a name for a scene still to be written; the round that closes the finding was never asked which scene
 *    now proves it, and never saw the names of the PR's registered scenes.
 * A: a delta round lists those findings (S1…) and the PR's registered scenes. The reviewer answers `FINDING-SCENE <n>: <scene> | <why>`;
 *    only a listed scene with a reason is taken. The signing rule is unchanged: the chosen scene must still pass at the head.
 */
import { scenesNamed } from '../requirement-judge/sim-evidence-scenes.js';
import type { ReviewFinding } from './proof.js';

/** The scenes a PR's whole diff registers or names · pure. A scene the PR itself adds is not in the installed registry yet. */
export function prScenes(diff: string, index: ReadonlyMap<string, string>): string[] {
  const added = new Set<string>();
  let pack = false;
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) pack = / b\/src\/ux-sim\/worlds\/\S+\.yaml$/u.test(line);
    else if (pack) { const id = /^\+\s*-\s+id:\s*["']?([\w.-]+)["']?\s*$/u.exec(line)?.[1]; if (id) added.add(id); }
  }
  const lines = diff.split('\n').filter(l => l.startsWith('+') && !l.startsWith('+++')).join('\n');
  // A bare id such as «C1» is an ordinary word in a diff: it counts only where the PR registers it.
  return [...new Set([...added, ...scenesNamed(lines, index).filter(id => id.includes('-'))])].sort();
}

/** Core findings of a saved review whose scene is missing or registered nowhere. */
export const unprovenCores = (findings: readonly ReviewFinding[] | undefined, scenes: readonly string[], index: ReadonlyMap<string, string>): string[] =>
  (findings ?? []).filter(f => f.class === 'core' && (!f.scene || !(index.has(f.scene) || scenes.includes(f.scene)))).map(f => f.text);

export function findingSceneIntent(rows: readonly string[], scenes: readonly string[]): string {
  if (!rows.length || !scenes.length) return '';
  return [
    '아래 코어 지적은 증명 장면이 없거나, 적힌 이름의 장면이 등록돼 있지 않다. 지적마다 REQUIREMENTS 항목에 `FINDING-SCENE <번호>: <장면> | <그 장면이 이 지적을 잡는 이유 · 파일:줄>` 을 한 번 적는다.',
    '장면은 아래 목록에서만 고른다. 그 결함이 되살아나면 빨강이 되는 장면이어야 한다. 그런 장면이 없으면 `FINDING-SCENE <번호>: NONE | <이유>` 로 적는다 — 비슷한 이름으로 대신하지 않는다.',
    '장면 목록:', scenes.map(s => `- ${s}`).join('\n'),
    '장면이 필요한 지적:', rows.map((r, i) => `S${i + 1}: ${r}`).join('\n'),
  ].join('\n\n');
}

/** finding text → chosen scene. An unlisted scene, a missing reason or two different answers for one number are not
 *  taken. The same answer twice is one answer: an ACP reviewer can print its draft and its final review (#47334, 12-22). */
export function chosenScenes(requirements: readonly string[] | undefined, rows: readonly string[], scenes: readonly string[]): Map<string, string> {
  const out = new Map<string, string>(), seen = new Set<number>();
  for (const line of requirements ?? []) {
    const m = /^FINDING-SCENE\s+S?(\d+):\s*`?([\w./-]+)`?\s*(?:[|—]\s*(.*\S))?\s*$/iu.exec(line.trim());
    if (!m) continue;
    const n = Number(m[1]), row = rows[n - 1];
    if (!row) continue;
    const scene = m[2]!.split('/').pop()!;
    if (seen.has(n)) { if (out.get(row) !== scene) out.delete(row); continue; }
    seen.add(n);
    if (m[3] && scenes.includes(scene)) out.set(row, scene);
  }
  return out;
}
