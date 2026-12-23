// Classify a measured PR diff. A missing or empty reading is not a clean diff.
export type SceneWay = 'partial' | 'complete' | 'not-required' | 'unknown';
export interface SceneReview { pr: number; head: string | null; way: SceneWay; action: string }

export function sceneReview(pr: number, expectedHead: string | null, reading: { head: string; files: readonly string[] } | null): SceneReview {
  if (!reading || !reading.head || !reading.files.length || reading.files.some(f => !f.trim()) || (expectedHead && !reading.head.startsWith(expectedHead))) {
    return { pr, head: expectedHead, way: 'unknown', action: 'Read the PR changed files again; no conclusion was measured.' };
  }
  const scene = reading.files.some(f => /^src\/ux-sim\/(?:sim-world|worlds\/(?:packs|expect))\//.test(f));
  const code = reading.files.some(f => !/^(?:docs|release)\//.test(f) && !/\.(?:md|mdx|txt|rst)$/i.test(f));
  return { pr, head: reading.head, way: scene ? 'complete' : code ? 'partial' : 'not-required',
    action: scene ? 'Scene changed in this PR.' : code ? 'Add the done-when checks to the cell scene on this same PR branch before landing.' : 'Documentation-only PR.' };
}
