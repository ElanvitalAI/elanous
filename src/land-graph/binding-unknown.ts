/** JUDGE-GREEN-PR-BINDING — the «binding unknown» reason of a merged PR whose body the judge butler's PR-meta cache has not
 *  read yet (src/land-graph/pr-binding.ts boundPrs). A leaf module: the work-next lanes (src/steward/space/cell-wait.ts) match
 *  the same string without loading the binding policy reader. */
export const BINDING_UNKNOWN_WHY = 'PR body not read yet (binding unknown · next tick)';
