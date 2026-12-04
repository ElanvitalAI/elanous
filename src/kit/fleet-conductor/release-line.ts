// FLEET-LOOKAHEAD-BOARDS — the ONE call site where the fleet conductor learns which boards to read.
// RELEASE-LINE-SINGLE-SOURCE (대표 12-04 17:46): the body is one call to the single release-line resolver
// (src/release-loop/release-line.ts · `eln release line`) — the working board, then the next N scheduled boards (the same walk
// `eln work next` uses). Nothing else in the conductor names a version.
import { releaseBoards } from '../../release-loop/release-line.js';

/** The working board, then the next `lookahead` boards of the release line (ascending). */
export function fleetBoards(lookahead: number): string[] {
  return releaseBoards(lookahead);
}
