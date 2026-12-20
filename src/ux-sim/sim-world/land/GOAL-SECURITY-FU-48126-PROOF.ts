// SECURITY-FU-48126 — post-land security follow-up for #48126 (SEAT-RENAME-DIRECTOR · check score 1 · class auth ·
// src/cli/pr-cli.ts). #48126 granted a direct `pr land` merge to a face seat, but the grant and the audit read the
// track differently: the grant folded case while the audit wrote the raw ELANOUS_TRACK. A padded or lower-case track
// therefore landed under a seat name other than the seat that was allowed. Replayed through the real door:
// C1 the grant and the audited seat are the same normalized face seat — DIRECTOR and OP (the cutover name), trimmed,
//    any case. The audit line runPrLand writes carries that seat, not the raw track.
// C2 a look-alike (OPC · OP-SHADOW · CLAUDE-OP) is refused and never reaches a landing command.
// E1 outside the scored path the door keeps its results: a hold still passes, a train runner still passes and is
//    audited as itself, and a call with no seat identity still takes the manual CLI path.
import { authorizePrLandDirectMerge, runPrLand } from '../../../cli/pr-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SECURITY-FU-48126-PROOF',
  title: 'SECURITY-FU-48126: a direct merge is granted and audited as the same normalized face seat',
  async run(ctx) {
    const grant = {
      director: authorizePrLandDirectMerge({}, { ELANOUS_TRACK: ' director ' } as unknown as NodeJS.ProcessEnv),
      organ: authorizePrLandDirectMerge({}, { ELANOUS_TRACK: 'op' } as unknown as NodeJS.ProcessEnv),
      lookalike: authorizePrLandDirectMerge({}, { ELANOUS_TRACK: 'OPC' } as unknown as NodeJS.ProcessEnv),
      shadow: authorizePrLandDirectMerge({}, { ELANOUS_TRACK: 'OP-SHADOW' } as unknown as NodeJS.ProcessEnv),
      coach: authorizePrLandDirectMerge({}, { ELANOUS_TRACK: 'CLAUDE-OP' } as unknown as NodeJS.ProcessEnv),
    };
    const prior = { track: process.env.ELANOUS_TRACK, runner: process.env.ELANOUS_TRAIN_RUNNER };
    const audits: unknown[] = [];
    const commands: string[] = [];
    const auditOf = async (track: string) => {
      process.env.ELANOUS_TRACK = track;
      delete process.env.ELANOUS_TRAIN_RUNNER;
      const { debug } = await import('../../../debug/log.js');
      const logged = { log: (...args: unknown[]) => { if (args[0] === 'pr.land' && args[1] === 'train-only-bypass') audits.push(args[2]); } };
      const orig = debug.log;
      debug.log = logged.log as typeof debug.log;
      try {
        const code = await runPrLand({}, {
          currentBranch: () => 'main', resolveBase: () => 'origin/main',
          run: (command, args) => { commands.push(`${command} ${args.join(' ')}`); return { ok: true, out: '' }; },
          out: { log: () => {}, error: () => {} },
        });
        return code;
      } finally { debug.log = orig; }
    };
    const directorCode = await auditOf(' director ');
    const refusedCode = await auditOf('OPC');
    const edges = {
      hold: authorizePrLandDirectMerge({ hold: true }, { ELANOUS_TRACK: 'OPC' } as unknown as NodeJS.ProcessEnv),
      runner: authorizePrLandDirectMerge({}, { ELANOUS_TRACK: 'OPT', ELANOUS_TRAIN_RUNNER: '1' } as unknown as NodeJS.ProcessEnv),
      seatless: authorizePrLandDirectMerge({}, {} as unknown as NodeJS.ProcessEnv),
    };
    if (prior.track === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = prior.track;
    if (prior.runner === undefined) delete process.env.ELANOUS_TRAIN_RUNNER; else process.env.ELANOUS_TRAIN_RUNNER = prior.runner;
    const seen = { grant, directorCode, refusedCode, audits, gh: commands.some((c) => c.startsWith('gh ')), edges };
    ctx.recorder.event('security-fu-48126', seen);
    const want = {
      grant: {
        director: { allowed: true, auditActor: 'OP', seat: 'DIRECTOR' },
        organ: { allowed: true, auditActor: 'OP', seat: 'OP' },
        lookalike: { allowed: false, seat: 'OPC' },
        shadow: { allowed: false, seat: 'OP-SHADOW' },
        coach: { allowed: false, seat: 'CLAUDE-OP' },
      },
      directorCode: 1, refusedCode: 1, audits: [{ actor: 'OP', seat: 'DIRECTOR', pr: null, hold: false }], gh: false,
      edges: { hold: { allowed: true }, runner: { allowed: true, auditActor: 'train-runner', seat: 'OPT' }, seatless: { allowed: true } },
    };
    return JSON.stringify(seen) === JSON.stringify(want)
      ? { ok: true }
      : { ok: false, reason: 'grant and audit name different seats', diff: JSON.stringify({ seen, want }) };
  },
}];
