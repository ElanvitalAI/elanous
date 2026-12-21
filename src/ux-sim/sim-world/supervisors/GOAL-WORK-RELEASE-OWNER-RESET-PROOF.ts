import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { formatReleaseClaim, loadHandReleasePolicy, releaseHand, type HandClaim, type HandReleaseDeps } from '../../../kit/hand-release/index.js';
import type { SimWorldScenario } from '../types.js';

const id = 'GOAL-WORK-RELEASE-OWNER-RESET-PROOF';
const { fixtures: f } = parse(readFileSync(new URL('../../worlds/packs/supervisors/GOAL-WORK-RELEASE-OWNER-RESET-PROOF.yaml', import.meta.url), 'utf8')) as { fixtures: { seat: string; coordinator: string; other: string; cell: string } };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'Release hand ownership without assigning the coordinator',
  async run({ recorder }) {
    const outcomes = [false, true].map(race => {
      let row: HandClaim = { cell: f.cell, status: 'yellow', owner: f.seat, writer: f.seat };
      const deps: HandReleaseDeps = {
        now: () => new Date(0), claim: () => row,
        clearWriter: () => { row = { ...row, writer: null }; return 'swapped'; },
        returnOwner: (claim, to) => {
          if (race) row = { ...row, owner: f.other };
          if (row.owner !== claim.owner) return 'lost';
          row = { ...row, owner: to }; return 'swapped';
        },
        coordinatorOf: () => f.coordinator, heldCells: () => [], seatDir: () => '', worktrees: () => [],
        archive: () => '', removeWorktree: () => {}, processesUnder: () => [], stop: () => true,
        unreadMail: () => [{ id: 1, from: f.other, body: f.cell }], forwardMail: () => 2, runtimeOf: () => undefined, requestReset: () => true,
        listDir: () => [], record: () => {},
      };
      const report = releaseHand({ seat: f.seat, cell: f.cell, event: 'released' }, loadHandReleasePolicy(), deps);
      const line = formatReleaseClaim(report);
      const pass = row.owner === (race ? f.other : null) && row.writer === null
        && report.claim?.owner === (race ? 'lost' : 'swapped')
        && line.includes(race ? 'owner=lost ·' : 'owner=cleared ·')
        && !line.includes(f.coordinator) && report.mailForwarded?.[0]?.to === f.coordinator;
      return { row, report, line, pass };
    });
    const pass = outcomes.every(x => x.pass);
    recorder.event('done-when', { cell: id, pass, outcomes });
    return pass ? { ok: true } : { ok: false, diff: JSON.stringify(outcomes) };
  },
}];
