// GOAL-SECURITY-FU-48698-PROOF — SECURITY-FU-48698: OP pregate deferral enforces reviewer, approvedBy, and seat issuer.
// Drives the real opTickets() reader and the real seat-state/OP/tools/op-waiver.sh script against a fake OP_WAIVER_BASE
// issuer in ctx.universeRoot, comparing against independent literals.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { opTickets } from '../../../land-graph/train/pregate-waiver.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HEAD = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';
const HEAD12 = HEAD.slice(0, 12);
const SCRIPT = resolve(process.cwd(), 'seat-state/OP/tools/op-waiver.sh');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-SECURITY-FU-48698-PROOF',
    title: 'SECURITY-FU-48698: OP pregate deferral enforces reviewer, approvedBy, and seat issuer',
    async run(ctx) {
      const rr = join(ctx.universeRoot, 'review-results');
      mkdirSync(rr, { recursive: true });
      const writeStamp = (pr: number, body: unknown) =>
        writeFileSync(join(rr, `opwaiver-${pr}-${HEAD12}.json`), JSON.stringify(body));

      // PR 1: valid OP-waiver with approvedBy, pass verdict, exact head, exit 0
      writeStamp(1, {
        pr: 1, headCommit: HEAD, reviewer: 'OP-waiver', verdict: 'pass',
        waiver: { by: 'OP', approvedBy: 'OP(12-21 grant)', pregate: 'post-land', headTestRun: { sha: HEAD, fail: 0, exit: 0 } },
      });
      // PR 2: missing reviewer ('OP-waiver')
      writeStamp(2, {
        pr: 2, headCommit: HEAD, verdict: 'pass',
        waiver: { by: 'OP', approvedBy: 'OP(12-21 grant)', pregate: 'post-land', headTestRun: { sha: HEAD, fail: 0, exit: 0 } },
      });
      // PR 3: missing/blank approvedBy
      writeStamp(3, {
        pr: 3, headCommit: HEAD, reviewer: 'OP-waiver', verdict: 'pass',
        waiver: { by: 'OP', approvedBy: '   ', pregate: 'post-land', headTestRun: { sha: HEAD, fail: 0, exit: 0 } },
      });
      // PR 4: explicit fail verdict
      writeStamp(4, {
        pr: 4, headCommit: HEAD, reviewer: 'OP-waiver', verdict: 'fail',
        waiver: { by: 'OP', approvedBy: 'OP(12-21 grant)', pregate: 'post-land', headTestRun: { sha: HEAD, fail: 0, exit: 0 } },
      });
      // PR 5: non-OP issuer
      writeStamp(5, {
        pr: 5, headCommit: HEAD, reviewer: 'OP-waiver', verdict: 'pass',
        waiver: { by: 'TC', approvedBy: 'TC', pregate: 'post-land', headTestRun: { sha: HEAD, fail: 0, exit: 0 } },
      });

      const tickets = opTickets(ctx.universeRoot, true);
      const disabled = opTickets(ctx.universeRoot, false);
      const ticketResults = {
        valid: tickets.ticket(1, HEAD) ?? null,
        missingReviewer: tickets.ticket(2, HEAD) ?? null,
        blankApprovedBy: tickets.ticket(3, HEAD) ?? null,
        failVerdict: tickets.ticket(4, HEAD) ?? null,
        nonOpBy: tickets.ticket(5, HEAD) ?? null,
        invalidPr: tickets.ticket(0, HEAD) ?? null,
        disabled: disabled.ticket(1, HEAD) ?? null,
        scannedPrs: tickets.scan(0).map(r => r.pr),
      };

      // Fake seat issuer that records whether it was reached and what pregate field the extra JSON carried.
      const issuer = join(ctx.universeRoot, 'fake-issuer.sh');
      writeFileSync(issuer, '#!/usr/bin/env zsh\nprint -r -- "ISSUED pregate=$(jq -r \'.pregate // \"none\"\' "$4")"\n');
      chmodSync(issuer, 0o755);

      const extraOk = join(ctx.universeRoot, 'extra-ok.json');
      writeFileSync(extraOk, JSON.stringify({ headTestRun: { sha: HEAD, fail: 0, exit: 0 } }));
      const extraExit1 = join(ctx.universeRoot, 'extra-exit1.json');
      writeFileSync(extraExit1, JSON.stringify({ headTestRun: { sha: HEAD, fail: 0, exit: 1 } }));
      const extraNested = join(ctx.universeRoot, 'extra-nested.json');
      writeFileSync(extraNested, JSON.stringify({ waiver: { pregate: 'post-land' } }));
      const extraPlain = join(ctx.universeRoot, 'extra-plain.json');
      writeFileSync(extraPlain, JSON.stringify({ note: 'plain' }));

      const runSh = (args: string[], env: Record<string, string | undefined>) => {
        const res = spawnSync('zsh', [SCRIPT, ...args], {
          encoding: 'utf8',
          env: { PATH: process.env.PATH, OP_WAIVER_BASE: issuer, ...env } as unknown as NodeJS.ProcessEnv,
        });
        return { rc: res.status ?? -1, out: (res.stdout + res.stderr).trim() };
      };

      const shResults = {
        opDeferOk: runSh(['1', HEAD, 'reason', extraOk, '--pregate', 'post-land'], { OPW_ISSUER: 'OP', ELANOUS_TRACK: 'OP' }),
        equalsBypassRefused: runSh(['1', HEAD, 'reason', extraOk, '--pregate=post-land'], { OPW_ISSUER: 'TC' }),
        nonOpTrackRefused: runSh(['1', HEAD, 'reason', extraOk, '--pregate', 'post-land'], { OPW_ISSUER: 'OP', ELANOUS_TRACK: 'TC' }),
        exit1Refused: runSh(['1', HEAD, 'reason', extraExit1, '--pregate', 'post-land'], { OPW_ISSUER: 'OP', ELANOUS_TRACK: 'OP' }),
        nestedPregateRefused: runSh(['1', HEAD, 'reason', extraNested], { OPW_ISSUER: 'OP' }),
        plainPassThrough: runSh(['1', HEAD, 'reason', extraPlain], {}),
      };

      const seen = { ticketResults, shResults };
      ctx.recorder.event('security-fu-48698', seen);

      const wantTickets = {
        valid: `opwaiver-1-${HEAD12}.json`,
        missingReviewer: null,
        blankApprovedBy: null,
        failVerdict: null,
        nonOpBy: null,
        invalidPr: null,
        disabled: null,
        scannedPrs: [1],
      };
      const ok =
        JSON.stringify(ticketResults) === JSON.stringify(wantTickets) &&
        shResults.opDeferOk.rc === 0 && shResults.opDeferOk.out === 'ISSUED pregate=post-land' &&
        shResults.equalsBypassRefused.rc === 2 && !shResults.equalsBypassRefused.out.includes('ISSUED') &&
        shResults.nonOpTrackRefused.rc === 2 && !shResults.nonOpTrackRefused.out.includes('ISSUED') &&
        shResults.exit1Refused.rc !== 0 && !shResults.exit1Refused.out.includes('ISSUED') &&
        shResults.nestedPregateRefused.rc === 2 && !shResults.nestedPregateRefused.out.includes('ISSUED') &&
        shResults.plainPassThrough.rc === 0 && shResults.plainPassThrough.out === 'ISSUED pregate=none';

      return ok
        ? { ok: true }
        : simWorldFailure('SECURITY-FU-48698 authz checks failed', JSON.stringify({ seen, wantTickets }));
    },
  },
];
