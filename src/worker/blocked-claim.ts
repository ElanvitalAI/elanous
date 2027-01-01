// BLOCKED-NEEDS-EVIDENCE. S: on 12-23 nine of fourteen subagents, three child harnesses and ten missions ended «blocked» after minutes of a
// four-hour limit. C: the reasons were work that was left («not implemented yet», «the scene takes longer than 150 s», «the first part is
// missing»); the fleet took the word as the final result. Q: when is a body really blocked? A: when it names one of four things its folder
// cannot give it, and that thing can be checked. Every body kind asks this one judge.
// Observation: `capsule.workspace blocked-claim`. Decision: the kind and its evidence. Recovery: the text the same session is sent next.
import { existsSync, readFileSync, statfsSync, statSync } from 'node:fs';
import { join } from 'node:path';

export type BlockedKind = 'access' | 'decision' | 'other-pr' | 'server';
export interface BlockedClaimInput {
  /** The last text of the body, with its line `CHILD_HARNESS_END blocked <kind>: <evidence>`. */
  readonly said: string;
  /** Asks this body already got. */
  readonly continued: number;
  /** What was found that proves the claim, or null. */
  check(kind: BlockedKind, claim: string): string | null;
}
export type BlockedVerdict =
  | { readonly accept: true; readonly kind: BlockedKind; readonly evidence: string }
  | { readonly accept: false; /** What the same session is sent. */ readonly next: string };

export const BLOCKED_FILE = 'blocked.txt';
const KINDS: Readonly<Record<BlockedKind, { readonly means: string; readonly unproven: string }>> = {
  access: { means: `access: <what>, after you write «$ <the command you ran>» and below it the refusal it printed to ${BLOCKED_FILE} in the artifacts folder`,
    unproven: `no refused command was found in ${BLOCKED_FILE} in the artifacts folder` },
  decision: { means: 'decision: «the sentence of this goal that says a person decides it», word for word',
    unproven: 'this goal has no such sentence that leaves it to a person' },
  'other-pr': { means: 'other-pr: #<number> of an open pull request this work cannot start without',
    unproven: 'no such pull request is open' },
  server: { means: 'server: <disk or memory>, when this server has run out of it', unproven: 'this server still has disk and memory left' },
};
/** A body may also use the short form of a mission's result line: `blocked=access:<claim>`. */
const LINE = /^[ \t>*-]*(?:CHILD_HARNESS_END blocked[ \t]+|.*\bblocked=)(?:([a-z-]+)[ \t]*:[ \t]*)?(.*)$/gm;

/** The end that `src/agent/runner.ts` teaches every subagent: `BLOCKED: <reason> · <what you tried>`, alone or after its result line. On 12-24
 *  nine bodies in two and a half hours ended with it and none of them asked RUN-DOCTOR, because only the fleet's own line was read. */
export const blockedInOwnWords = (said: string): boolean => /^[ \t>*`-]*(?:CHILD_RESULT \S+ .*?)?\bBLOCKED:[ \t]*\S/m.test(said);

/** Take a blocked end only with a kind and evidence that was checked; otherwise say what is missing and send the body on. */
export function judgeBlockedClaim(input: BlockedClaimInput): BlockedVerdict {
  const line = [...input.said.matchAll(LINE)].at(-1), kind = line?.[1], claim = (line?.[2] ?? '').trim();
  let why = 'your last turn named work that is left, not a blocker';
  // A refusal is let go, never pushed against: the body only writes down what it already saw.
  if (kind === 'access' && !input.check('access', claim)) return { accept: false, next: `No recognized refused command was found in ${BLOCKED_FILE} in the artifacts folder. If something was refused to you, do not run it again and do not reach the same thing in another way. `
    + `Write «$ <the command you ran>» and below it the refusal it printed to ${BLOCKED_FILE} in the artifacts folder, then end with the same line. That is all; it ends your work. If nothing was refused, take the next step of the work now with a tool call.` };
  if (kind && Object.hasOwn(KINDS, kind)) {
    const known = kind as BlockedKind, evidence = input.check(known, claim);
    if (evidence) return { accept: true, kind: known, evidence };
    why = `your last turn said «${known}», but ${KINDS[known].unproven}`;
  }
  return { accept: false, next: `This is not a blocked end: ${why}. Something not implemented, not verified, slow or not possible in one way is work: take the next `
    + `step now with a tool call${input.continued > 1 ? ', another one than last time' : ''}, and go on until the delivery exists. If one check is out of reach here, do everything else and name `
    + `that check in your last answer. Never go around a refused permission, a secret you were not given or a deletion that needs a person: that is a blocker. A blocked end is taken only as one line CHILD_HARNESS_END blocked followed by one of these:\n${Object.values(KINDS).map(k => `- ${k.means}`).join('\n')}` };
}

const REFUSED = /permission denied|operation not permitted|not permitted|access denied|denied|forbidden|not allowed|blocked by|unauthori[sz]ed|not authori[sz]ed|authentication (?:failed|required|error)|not (?:logged|signed) in|(?:please|must|need to|have to) (?:log|sign) ?in|log ?in required|EACCES|EPERM|\b40[13]\b|refused|rejected|거절|권한/i;
/** A line that fails to connect is tried again later; nobody refused it. */
const OFFLINE = /connection (?:refused|reset|timed out)|could not resolve|unreachable|ECONNREFUSED|timed? ?out/i;
const PERSON = /person|people|human|owner|operator|CEO|사람|대표|주인|운영자/i;
const NOT = /\b(?:not|never|no|nobody|without|cannot)\b|n't\b|않|말라|말고|마라|마십시오|없이|필요 ?없/i;
const DECIDES = /decid|decision|approv|agree|choos|chosen|chose|consent|sign(?:s|ed)? off|\bask|결정|승인|정한|정하|묻|물어|동의/i;
// Only unambiguously completed decisions are dismissed; questions and conditionals stay open.
const PAST_DECISION = /\b(?:decided|chose|approved|agreed|consented|signed off)\b/i;
const UNCERTAIN_DECISION = /[?;:]|\b(?:if|whether|unless|would|could|should|might|may|will|must|need|needs|ask|but|and)\b/i;
/** What the fleet does itself once the work is in the folder. */
export const FLEET_STEP = /\b(?:pull request|PR)\b|\bpush/i;
const flat = (text: string) => text.replace(/\s+/g, ' ').trim();

export interface ServerLeft { readonly diskGb: number; readonly memoryGb: number | null }
/** Below this nothing a body does can finish. A slow or busy server is not out of anything. */
const OUT = { diskGb: 1, memoryGb: 0.5 };
function serverLeft(dir: string): ServerLeft {
  const disk = statfsSync(dir);
  // Free memory reads low on hosts that use it as cache, so only the kernel's own estimate counts.
  const kb = existsSync('/proc/meminfo') ? /^MemAvailable:\s+(\d+) kB/m.exec(readFileSync('/proc/meminfo', 'utf8'))?.[1] : undefined;
  return { diskGb: (disk.bavail * disk.bsize) / 1e9, memoryGb: kb ? Number(kb) / 1e6 : null };
}

/** The live check: the refusal a command printed, a sentence of the goal, a pull request that main does not hold yet, or what the server has left. */
export function blockedEvidence(at: { readonly goal: string; readonly artifactsDir: string; git(args: readonly string[]): string; left?(): ServerLeft }): BlockedClaimInput['check'] {
  return (kind, claim) => {
    try {
      if (kind === 'access') {
        const file = join(at.artifactsDir, BLOCKED_FILE);
        if (!existsSync(file) || statSync(file).size > 1_000_000) return null;
        const lines = readFileSync(file, 'utf8').split('\n').map(flat).filter(Boolean), refusal = lines.findIndex(l => !l.startsWith('$ ') && REFUSED.test(l) && !OFFLINE.test(l));
        // The command comes first, then what it printed: prose about a refusal is no run.
        const command = lines.slice(0, Math.max(0, refusal)).filter(l => /^\$ \S/.test(l)).at(-1);
        return command ? `${command.slice(0, 120)} → ${lines[refusal]!.slice(0, 160)}` : null;
      }
      if (kind === 'decision') {
        const said = flat(/«([^»]{12,})»/.exec(claim)?.[1] ?? '');
        return said.length >= 12 && PERSON.test(said) && DECIDES.test(said) && !NOT.test(said)
          && !(PAST_DECISION.test(said) && !UNCERTAIN_DECISION.test(said)) && flat(at.goal).includes(said) ? said.slice(0, 200) : null;
      }
      if (kind === 'server') {
        const { diskGb, memoryGb } = at.left ? at.left() : serverLeft(at.artifactsDir);
        return diskGb < OUT.diskGb ? `${diskGb.toFixed(1)} GB disk left` : memoryGb !== null && memoryGb < OUT.memoryGb ? `${memoryGb.toFixed(1)} GB memory left` : null;
      }
      const pr = /#(\d{1,7})\b/.exec(claim)?.[1];
      // The host drops the merge ref when a pull request is closed or landed, and main is read fresh: a copy of this morning proves nothing.
      if (!pr || !at.git(['ls-remote', 'origin', `refs/pull/${pr}/merge`]).trim()) return null;
      at.git(['fetch', '-q', '--no-tags', '--refmap=', 'origin', 'refs/heads/main']);
      return at.git(['log', '-1', '--format=%h', '--fixed-strings', `--grep=(#${pr})`, 'FETCH_HEAD']).trim() ? null : `#${pr} is open and not on main`;
    } catch { return null; } // what cannot be read proves nothing
  };
}

/** Asks without any change in between are what is limited: a body that works on is not cut by a count. */
export function askBudget(idleMax: number, mark: () => string, hardMax = idleMax): { /** May one more ask be sent? Counts it when it may. */ take(): boolean; /** Would `take` say yes now? Counts nothing. */ left(): boolean; readonly asked: number } {
  let asked = 0, idle = 0, last = mark();
  return {
    get asked() { return asked; },
    left: () => asked < hardMax && (idle < idleMax || (idleMax > 0 && mark() !== last)),
    take() {
      const now = mark();
      if (now !== last) { last = now; idle = 0; }
      if (idle >= idleMax || asked >= hardMax) return false;
      idle++; asked++;
      return true;
    },
  };
}

/** What a body's folder looks like: its commit and every changed file with size and time. '' = unreadable, which never counts as a change. */
export function folderMark(cwd: string, git: (args: readonly string[]) => string): string {
  try {
    const files = git(['status', '--porcelain', '-z', '--untracked-files=all']).split('\0').filter(Boolean);
    return [git(['rev-parse', 'HEAD']).trim(), ...files.map(f => { try { const s = statSync(join(cwd, f.slice(3))); return `${f}:${s.size}:${s.mtimeMs}`; } catch { return f; } })].join('\n');
  } catch { return ''; }
}
