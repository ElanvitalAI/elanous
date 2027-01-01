// NOBODY-TOOK-IT-IS-SAID (1 January: 74 of the night's 80 pieces waited nine hours. A rule refused all 29 rented servers, one of the
// three machines left lost every piece within three minutes of its start, and nobody was told: the standstill watch gives a
// background kind a day, and each start that died counted as a start).
// A kind of work whose waiting jobs are free to go and that no machine really takes for `minutes` is said once to its owner, with
// the reasons the machines gave. «Really takes» = a job of the kind ended well in that time, or one is running that has outlived its
// start (a third of the time). A job that only waits by design (a background kind behind landing checks) is not counted as waiting.
// Pure: the desk hands in what it sees; live.ts keeps the state and raises the incident.

export interface NobodyTookJob { readonly kind: string; readonly status: string; readonly startedAt?: string; readonly endedAt?: string }
export interface NobodyTookWaiting { readonly kind: string; readonly why: string }
/** kind → since when no machine took it, and whether that was said. */
export type NobodyTookState = Record<string, { since: string; told?: true }>;
export interface NobodyTookSaid { readonly kind: string; readonly since: string; readonly waiting: number; readonly line: string }

/** The reasons of one kind's waiting jobs, as «reason (n machines)», the largest first. A reason is «<machine>: <why>» in a list. */
export function machineReasons(whys: readonly string[], most = 4): string {
  const by = new Map<string, Set<string>>();
  for (const why of whys) for (const part of why.replace(/^[^:,]*: (?=\S+: )/u, '').split(', ')) {
    const m = /^(\S+): (.+)$/u.exec(part.trim());
    if (!m) continue;
    const reason = m[2]!.replace(/\(available [^)]*\)/gu, '').replace(/\s+/gu, ' ').trim().slice(0, 80);
    (by.get(reason) ?? by.set(reason, new Set()).get(reason)!).add(m[1]!);
  }
  return [...by].sort((a, b) => b[1].size - a[1].size || (a[0] < b[0] ? -1 : 1)).slice(0, most).map(([reason, hosts]) => `${reason} (${hosts.size} ${hosts.size === 1 ? 'machine' : 'machines'})`).join(' · ');
}

/** One look. `waiting` = this pass's waiting jobs with their reasons; `jobs` = every job the desk still holds (open and ended). */
export function nobodyTook(prev: NobodyTookState, waiting: readonly NobodyTookWaiting[], jobs: readonly NobodyTookJob[], nowMs: number, minutes: number | null): { state: NobodyTookState; tell: NobodyTookSaid[]; over: string[] } {
  const state: NobodyTookState = {}, tell: NobodyTookSaid[] = [], over: string[] = [];
  if (!minutes) return { state, tell, over: Object.keys(prev).filter(kind => prev[kind]!.told) };
  const windowMs = minutes * 60_000, survived = windowMs / 3; // not-policy: a start that lives a third of the time is a real start
  const free = new Map<string, string[]>();
  for (const w of waiting) if (!w.why.startsWith('background')) (free.get(w.kind) ?? free.set(w.kind, []).get(w.kind)!).push(w.why);
  const taken = (kind: string): boolean => jobs.some(j => j.kind === kind && (
    (j.status === 'done' && nowMs - Date.parse(j.endedAt ?? '') <= windowMs)
    || (j.status === 'running' && nowMs - Date.parse(j.startedAt ?? '') >= survived)));
  for (const kind of new Set([...free.keys(), ...Object.keys(prev)])) {
    const whys = free.get(kind);
    if (!whys?.length || taken(kind)) { if (prev[kind]?.told) over.push(kind); continue; }
    const since = prev[kind]?.since ?? new Date(nowMs).toISOString();
    const due = nowMs - Date.parse(since) >= windowMs;
    if (due && !prev[kind]?.told) {
      const reasons = machineReasons(whys);
      tell.push({ kind, since, waiting: whys.length, line: `No machine has taken «${kind}» for ${Math.round((nowMs - Date.parse(since)) / 60_000)} minutes: ${whys.length} wait.${reasons ? ` What the machines say: ${reasons}.` : ` What the desk says: ${whys[0]!.slice(0, 160)}.`} This ends when a job of this kind runs or ends well, not with an acknowledgement.` });
    }
    state[kind] = { since, ...(prev[kind]?.told || due ? { told: true as const } : {}) };
  }
  return { state, tell, over };
}
