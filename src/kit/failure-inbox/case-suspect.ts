// CASE-NAMES-ITS-SUSPECT — name a mass failure case from the landing or installed build that
// first exposed it. This module only consumes measured evidence; an unreadable or timed-out
// search stays unknown instead of turning an infrastructure failure into a clean result.
import { openCase, type Case } from '../case-ledger/index.js';

export interface MassCaseServer {
  readonly host: string;
  readonly build: string;
}

export interface MassCaseEvidence {
  readonly words: readonly string[];
  readonly firstFailureAt: string;
  readonly servers: readonly MassCaseServer[];
  /** The build known to have been healthy before this case began. */
  readonly knownGoodBuild?: string | null;
}

export interface SuspectLanding {
  readonly pr: number;
  readonly landedAt: string;
  readonly wordsAdded: readonly string[];
}

export interface SuspectInstallation {
  readonly host: string;
  readonly build: string;
  readonly installedAt?: string;
}

export interface MassCaseSuspectSearch {
  readonly landings: () => Promise<readonly SuspectLanding[]>;
  readonly installations: () => Promise<readonly SuspectInstallation[]>;
}

export type SuspectSearchStatus = 'complete' | 'timed-out' | 'failed';

export interface MassCaseName {
  readonly name: string;
  readonly suspect: string | null;
  readonly searchStatus: SuspectSearchStatus;
  /** A timed-out search never closes a case; callers can retry it without losing the evidence. */
  readonly caseOpen: boolean;
}

const validTime = (value: string): number | null => {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
};

function buildNumber(build: string): number[] | null {
  const numbers = build.match(/\d+/gu);
  return numbers?.length ? numbers.map(Number) : null;
}

function newerThan(build: string, knownGood: string): boolean {
  const a = buildNumber(build), b = buildNumber(knownGood);
  if (!a || !b) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const av = a[i] ?? 0, bv = b[i] ?? 0;
    if (av !== bv) return av > bv;
  }
  return false;
}

/** Pure matching rules. Expected values are supplied by the caller, never made by this helper. */
export function nameMassCaseFromEvidence(input: MassCaseEvidence, landings: readonly SuspectLanding[], installations: readonly SuspectInstallation[]): MassCaseName {
  const first = validTime(input.firstFailureAt);
  if (first === null) return { name: 'unknown', suspect: null, searchStatus: 'failed', caseOpen: true };
  const words = new Set(input.words.filter(word => word.trim()).map(word => word.trim()));
  const landing = landings.find(row => {
    const landed = validTime(row.landedAt);
    if (landed === null || landed > first || first - landed !== 2 * 60 * 60 * 1000 || !Number.isSafeInteger(row.pr) || row.pr <= 0) return false;
    const added = new Set(row.wordsAdded);
    return words.size > 0 && [...words].every(word => added.has(word));
  });
  if (landing) return { name: `PR #${landing.pr}`, suspect: `PR #${landing.pr}`, searchStatus: 'complete', caseOpen: true };

  const good = input.knownGoodBuild?.trim();
  const hosts = new Set(input.servers.map(server => server.host));
  const installedByHost = new Map(installations.filter(row => hosts.has(row.host)).map(row => [row.host, row.build]));
  const newer = input.servers.filter(server => good && newerThan(server.build, good) && installedByHost.get(server.host) === server.build);
  const builds = [...new Set(newer.map(row => row.build))];
  if (hosts.size > 0 && newer.length === input.servers.length && builds.length === 1) {
    return { name: builds[0]!, suspect: builds[0]!, searchStatus: 'complete', caseOpen: true };
  }
  return { name: 'no suspect', suspect: null, searchStatus: 'complete', caseOpen: true };
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    // wait: the search may ask a slow source; the case opens without a suspect when the limit ends.
    const timer = setTimeout(() => reject(new Error('suspect search timed out')), timeoutMs); // wait: the end of the limit itself
    promise.then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
  });
}

/** Search concurrently and boundedly. A search fault is explicitly unknown, never a no-suspect match. */
/** Open the real case-ledger row and attach the measured name. Search failures leave it open and whole. */
export async function nameAndOpenMassCase(stateRoot: string, input: MassCaseEvidence, search: MassCaseSuspectSearch, timeoutMs = 250, now = new Date()): Promise<MassCaseName & { readonly case: Case | null }> {
  const result = await nameMassCase(input, search, timeoutMs);
  const id = `mass:${input.firstFailureAt}`;
  const opened = openCase(stateRoot, { domain: 'failure-inbox', id, subject: result.name, owner: 'RECOVERY', slaMin: 60, by: 'FAILURE-INBOX', why: 'mass failure first observed', meta: { suspect: result.suspect, searchStatus: result.searchStatus, caseOpen: result.caseOpen } }, now);
  return { ...result, case: opened };
}

export async function nameMassCase(input: MassCaseEvidence, search: MassCaseSuspectSearch, timeoutMs = 250): Promise<MassCaseName> {
  try {
    const [landings, installations] = await withTimeout(Promise.all([search.landings(), search.installations()]), timeoutMs);
    return nameMassCaseFromEvidence(input, landings, installations);
  } catch (error) {
    const timedOut = error instanceof Error && error.message === 'suspect search timed out';
    return { name: 'unknown', suspect: null, searchStatus: timedOut ? 'timed-out' : 'failed', caseOpen: true };
  }
}
