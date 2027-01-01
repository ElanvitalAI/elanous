// HOME-LEDGER (stair 1 of «one root» · the CEO, 2027-01-01 «… or at least a list of every folder that was touched»).
// S: 718 entries lay directly in the homes of the four own machines; 381 were ours and outside the root (~/elanous), and nothing
//    said who made which. The guardian's home-tidy sees only Elanous git checkouts older than a day.
// C: nobody counted, so nobody saw it grow; a maker can be named only while its process still runs.
// Q: what is outside the root on each own machine, who made it, and what is new?
// A: this file is the pure part: the listing script, its reader, the maker rule (running process and its owner folder › name rule ›
//    unknown) and the fold into ONE ledger. ./run.ts reads the machines and writes. It counts and tells; it never moves or refuses.
// 세 얼굴: 관측 = <state>/home-ledger/last.json (one number pair per machine) ⊕ ledger.jsonl / 판단 근거 = graphs/policies/home-ledger.yaml ⊕
//   elan-workdir.yaml host_layout / 수복과 인계 = one line to the maker (or tell_unknown) for each new entry; a machine that does not
//   answer keeps its rows (no answer is never «gone»).
import { parse } from 'yaml';

export interface HomeLedgerPolicy {
  readonly on: 0 | 1;
  readonly classes: readonly string[];
  readonly probeMs: number;
  readonly detailMs: number;
  readonly newWindowH: number;
  readonly linesPerPass: number;
  readonly tellUnknown: string;
  readonly from: string;
  readonly person: readonly string[];
  readonly vendor: readonly RegExp[];
  readonly nameRules: readonly { readonly match: RegExp; readonly maker: string }[];
  readonly ownerRoots: readonly string[];
}

const bad = (m: string): never => { throw new Error(`home-ledger.yaml: ${m}`); };
const text = (v: unknown, l: string): string => (typeof v === 'string' && v.trim() ? v.trim() : bad(`${l} must be a word`));
const positive = (v: unknown, l: string): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : bad(`${l} must be a number above 0`));
const list = (v: unknown, l: string): string[] => (Array.isArray(v) && v.every(x => typeof x === 'string' && x !== '') ? v as string[] : bad(`${l} must be a list of words`));
const pattern = (v: string, l: string): RegExp => { try { return new RegExp(v, 'u'); } catch { return bad(`${l} is not a pattern: ${v}`); } };

/** Read graphs/policies/home-ledger.yaml. A bad value names itself; nothing is guessed. */
export function parseHomeLedgerPolicy(source: string): HomeLedgerPolicy {
  const r = (parse(source) ?? {}) as Record<string, unknown>;
  if (r.version !== 1) bad('version must be 1');
  if (r.on !== 0 && r.on !== 1) bad('on must be 0 or 1');
  const rules = Array.isArray(r.name_rules) ? r.name_rules as Record<string, unknown>[] : bad('name_rules must be a list');
  const roots = list(r.owner_roots, 'owner_roots');
  if (!roots.every(p => /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/u.test(p) && !p.split('/').includes('..'))) bad('owner_roots are folders under the home, without ..');
  return {
    on: r.on as 0 | 1,
    classes: list(r.classes, 'classes'),
    probeMs: positive(r.probe_ms, 'probe_ms'), detailMs: positive(r.detail_ms, 'detail_ms'),
    newWindowH: positive(r.new_window_h, 'new_window_h'), linesPerPass: positive(r.lines_per_pass, 'lines_per_pass'),
    tellUnknown: text(r.tell_unknown, 'tell_unknown'), from: text(r.from, 'from'),
    person: list(r.person, 'person'),
    vendor: list(r.vendor, 'vendor').map((v, i) => pattern(v, `vendor[${i}]`)),
    nameRules: rules.map((x, i) => ({ match: pattern(text(x?.match, `name_rules[${i}].match`), `name_rules[${i}].match`), maker: text(x?.maker, `name_rules[${i}].maker`) })),
    ownerRoots: roots,
  };
}

// ── what a machine answers ────────────────────────────────────────────────────────────────────────────────────────────────────

export type EntryKind = 'dir' | 'file' | 'link' | 'other';
export interface HomeEntry { readonly name: string; readonly kind: EntryKind; readonly bornAt: string | null; readonly changedAt: string | null; readonly bytes: number | null }
export interface HomeProcess { readonly pid: number; readonly ppid: number; readonly comm: string }
export interface HomeDetail { readonly processes: readonly HomeProcess[]; /** pid → working folder, relative to the home (outside the home: absent) */ readonly cwds: ReadonlyMap<number, string>; /** folder name → commit of its git checkout */ readonly heads: ReadonlyMap<string, string> }

/** One listing of the top of the home: a line per entry (name, kind, made, changed, bytes). BSD stat first, GNU stat else. Read only. */
export const LISTING_SCRIPT = [
  'cd "$HOME" || exit 1',
  'if stat -f %N . >/dev/null 2>&1; then stat -f "E%t%N%t%HT%t%B%t%m%t%z" .[!.]* * 2>/dev/null',
  'else stat --printf="E\\t%n\\t%F\\t%W\\t%Y\\t%s\\n" .[!.]* * 2>/dev/null; fi',
  'echo "END"',
].join('\n');

/** A name the detail script may carry inside single quotes. Any other name gets no git reading (it is still listed). */
const QUOTABLE = /^[A-Za-z0-9._@+,=-][A-Za-z0-9._@+,= -]*$/u;

/** The second question, asked only of a machine that shows a new name: the process table, every working folder, the commits of the new folders. */
export function detailScript(newDirs: readonly string[]): string {
  const dirs = newDirs.filter(n => QUOTABLE.test(n));
  return [
    'cd "$HOME" || exit 1',
    'echo "HOME $HOME"',
    'ps -axo pid=,ppid=,comm= 2>/dev/null | sed "s/^/P /"',
    'if command -v lsof >/dev/null 2>&1; then lsof -a -d cwd -Fpn 2>/dev/null | sed "s/^/L /"',
    'else for p in /proc/[0-9]*; do l=$(readlink "$p/cwd" 2>/dev/null) && echo "L p${p#/proc/}" && echo "L n$l"; done; fi',
    ...dirs.map(d => `[ -e '${d}/.git' ] && echo "G ${d}	$(git -C '${d}' rev-parse HEAD 2>/dev/null)"`),
    'echo "END"',
  ].join('\n');
}

const iso = (seconds: string): string | null => { const n = Number(seconds); return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : null; }; // not-policy: seconds to milliseconds
const kindOf = (word: string): EntryKind => { const w = word.toLowerCase(); return w === 'directory' ? 'dir' : w.startsWith('regular') ? 'file' : w === 'symbolic link' ? 'link' : 'other'; };

/** The listing as entries, or null when the answer is not whole (cut, empty, another shell's error): a half answer proves nothing. */
export function parseListing(out: string): HomeEntry[] | null {
  const lines = out.split('\n').map(l => l.replace(/\r$/u, ''));
  if (!lines.includes('END')) return null;
  const entries: HomeEntry[] = [];
  for (const line of lines) {
    const p = line.split('\t');
    if (p[0] !== 'E' || p.length !== 6 || !p[1] || p[1] === '.' || p[1] === '..' || p[1].includes('/')) continue; // not-policy: six fields of one listing line
    const bytes = Number(p[5]);
    const kind = kindOf(p[2]!);
    entries.push({ name: p[1], kind, bornAt: iso(p[3]!), changedAt: iso(p[4]!), bytes: kind === 'file' && Number.isFinite(bytes) ? bytes : null });
  }
  return entries;
}

export function parseDetail(out: string): HomeDetail | null {
  const lines = out.split('\n');
  if (!lines.includes('END')) return null;
  const home = lines.find(l => l.startsWith('HOME '))?.slice('HOME '.length).replace(/\/+$/u, '');
  if (!home) return null;
  const processes: HomeProcess[] = [], cwds = new Map<number, string>(), heads = new Map<string, string>();
  let pid: number | null = null;
  for (const line of lines) {
    const p = /^P\s+(\d+)\s+(\d+)\s+(.*)$/u.exec(line);
    if (p) { processes.push({ pid: Number(p[1]), ppid: Number(p[2]), comm: p[3]!.trim().split('/').pop() ?? '' }); continue; }
    if (line.startsWith('L p')) { pid = Number(line.slice('L p'.length)); continue; }
    if (line.startsWith('L n') && pid !== null) { const path = line.slice('L n'.length); if (path.startsWith(`${home}/`)) cwds.set(pid, path.slice(home.length + 1)); continue; }
    const g = /^G (.+)\t([a-f0-9]{40,64})$/u.exec(line);
    if (g) heads.set(g[1]!, g[2]!);
  }
  return { processes, cwds, heads };
}

// ── the ledger ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

export type EntryClass = 'ours' | 'person' | 'vendor';
export type MakerEvidence = 'process-owner' | 'name-rule' | 'unknown';
export interface HomeLedgerRow {
  readonly host: string;
  /** `~/<name>` */
  readonly path: string;
  readonly kind: EntryKind;
  readonly class: EntryClass;
  /** when the file system says it was made; when that is unknown, when it was first read */
  readonly firstSeen: string;
  readonly readAt: string;
  /** the first reading of a machine: what lay there before anybody counted. No line is sent for these. */
  readonly baseline: boolean;
  readonly maker: string | null;
  readonly evidence: MakerEvidence;
  /** what was seen: «zsh (pid 412) works inside, started under elanous-hq/seats/OP» · «name rule ^\.?op-» */
  readonly evidenceLine: string;
  /** bytes of a file; a folder is not walked */
  readonly bytes: number | null;
  /** a git folder whose commit HQ has: true · HQ lacks it: false · no git folder or not asked: null (not known) */
  readonly heldAtHq: boolean | null;
  readonly goneAt: string | null;
}
export interface HomeLedgerLine { readonly to: string; readonly key: string; readonly body: string; readonly refs: readonly string[] }
export interface HostCount { readonly oursOutside: number; readonly new24h: number }

export function classify(name: string, p: HomeLedgerPolicy, allowed: ReadonlySet<string>): EntryClass | 'inside' {
  if (allowed.has(name)) return 'inside';
  if (p.person.includes(name)) return 'person';
  return p.vendor.some(v => v.test(name)) ? 'vendor' : 'ours';
}

const ownerUnder = (cwd: string | undefined, roots: readonly string[]): { owner: string; root: string } | null => {
  if (!cwd) return null;
  for (const root of roots) if (cwd.startsWith(`${root}/`)) { const owner = cwd.slice(root.length + 1).split('/')[0]; if (owner) return { owner, root }; }
  return null;
};

/** Who made `name`: a process working inside it and the owner folder it (or the process that started it) works under › a name rule › unknown. */
export function makerOf(name: string, p: HomeLedgerPolicy, detail: HomeDetail | null): Pick<HomeLedgerRow, 'maker' | 'evidence' | 'evidenceLine'> {
  let seen = '';
  if (detail) {
    const byPid = new Map(detail.processes.map(x => [x.pid, x]));
    for (const [pid, cwd] of detail.cwds) {
      if (cwd !== name && !cwd.startsWith(`${name}/`)) continue;
      const first = byPid.get(pid);
      seen ||= `${first?.comm || 'a process'} (pid ${pid}) works inside`;
      const walked = new Set<number>();
      for (let at = first; at && !walked.has(at.pid); at = byPid.get(at.ppid)) {
        walked.add(at.pid);
        const hit = at.pid === pid ? null : ownerUnder(detail.cwds.get(at.pid), p.ownerRoots);
        if (hit) return { maker: hit.owner, evidence: 'process-owner', evidenceLine: `${first?.comm || 'a process'} (pid ${pid}) works inside, started by ${at.comm || 'a process'} (pid ${at.pid}) under ${hit.root}/${hit.owner}` };
      }
    }
  }
  for (const rule of p.nameRules) {
    const m = rule.match.exec(name);
    if (m) return { maker: rule.maker.replace(/\$(\d)/gu, (_, i: string) => m[Number(i)] ?? ''), evidence: 'name-rule', evidenceLine: `name rule ${rule.match.source}${seen ? ` · ${seen}` : ''}` };
  }
  return { maker: null, evidence: 'unknown', evidenceLine: seen || 'no process works inside and no name rule fits' };
}

export interface FoldInput {
  readonly host: string;
  readonly now: Date;
  readonly policy: HomeLedgerPolicy;
  /** names the host layout allows at the top of a home (its root, the places not yet moved, the tool folders) */
  readonly allowed: ReadonlySet<string>;
  /** this machine's rows that are not gone */
  readonly open: readonly HomeLedgerRow[];
  /** has this machine been read before? The first reading is the baseline. */
  readonly readBefore: boolean;
  readonly entries: readonly HomeEntry[];
  readonly detail: HomeDetail | null;
  readonly heldAtHq?: (commit: string) => boolean | null;
}
export interface FoldResult { readonly added: HomeLedgerRow[]; readonly gone: HomeLedgerRow[]; readonly lines: HomeLedgerLine[]; readonly count: HostCount }

/** Names in this listing that the ledger does not hold yet and that are ours: only they need the second question. */
export function newOurs(i: Pick<FoldInput, 'policy' | 'allowed' | 'open' | 'entries'>): HomeEntry[] {
  const known = new Set(i.open.map(r => r.path));
  return i.entries.filter(e => !known.has(`~/${e.name}`) && classify(e.name, i.policy, i.allowed) === 'ours');
}

export function countOf(open: readonly HomeLedgerRow[], now: Date, p: HomeLedgerPolicy): HostCount {
  const ours = open.filter(r => r.class === 'ours' && !r.goneAt);
  const since = now.getTime() - p.newWindowH * 3_600_000; // not-policy: hours to milliseconds
  return { oursOutside: ours.length, new24h: ours.filter(r => Date.parse(r.firstSeen) >= since).length };
}

/** One reading of one machine against its open rows. */
export function foldHome(i: FoldInput): FoldResult {
  const at = i.now.toISOString();
  const known = new Map(i.open.map(r => [r.path, r]));
  const seen = new Set<string>();
  const added: HomeLedgerRow[] = [];
  for (const e of i.entries) {
    const cls = classify(e.name, i.policy, i.allowed);
    if (cls === 'inside') continue;
    const path = `~/${e.name}`;
    seen.add(path);
    if (known.has(path)) continue;
    const who = cls === 'ours' ? makerOf(e.name, i.policy, i.detail) : { maker: null, evidence: 'unknown' as const, evidenceLine: cls === 'person' ? 'the person\'s own folder' : 'another tool\'s file' };
    const head = i.detail?.heads.get(e.name);
    added.push({ host: i.host, path, kind: e.kind, class: cls, firstSeen: e.bornAt ?? at, readAt: at, baseline: !i.readBefore, ...who, bytes: e.bytes,
      heldAtHq: head && i.heldAtHq ? i.heldAtHq(head) : null, goneAt: null });
  }
  const gone = i.open.filter(r => !seen.has(r.path)).map(r => ({ ...r, goneAt: at }));
  const tell = added.filter(r => r.class === 'ours' && !r.baseline);
  const say = (r: HomeLedgerRow): string => `New outside the root on ${r.host}: ${r.path} (${r.kind}, made ${r.firstSeen}). `
    + (r.maker ? `Maker: ${r.maker} — ${r.evidenceLine}. ` : `Maker unknown — ${r.evidenceLine}. `)
    + `${r.heldAtHq === true ? 'HQ holds its commit. ' : r.heldAtHq === false ? 'HQ does not hold its commit. ' : ''}`
    + 'Work folders live under ~/elanous/work/<owner>/ — ask for one with `eln hand workspace take` or `ensure`. Nothing was moved; this line is the record.';
  const first = tell.slice(0, i.policy.linesPerPass), rest = tell.slice(i.policy.linesPerPass);
  const lines: HomeLedgerLine[] = first.map(r => ({ to: r.maker ?? i.policy.tellUnknown, key: `home-ledger:new:${r.host}:${r.path}:${r.firstSeen}`, body: say(r), refs: [`host:${r.host}`, `path:${r.path}`] }));
  if (rest.length) lines.push({ to: i.policy.tellUnknown, key: `home-ledger:more:${i.host}:${at}`, refs: [`host:${i.host}`],
    body: `${rest.length} more new entries outside the root on ${i.host} in this pass: ${rest.map(r => r.path).join(' · ')}. They are in the ledger with their makers.` });
  const still = i.open.filter(r => seen.has(r.path));
  return { added, gone, lines, count: countOf([...still, ...added], i.now, i.policy) };
}

/** The hourly line: one pair per machine. A machine that was not read says so. */
export function reportLine(hosts: Readonly<Record<string, (HostCount & { read: true }) | { read: false; why: string }>>): string {
  const parts = Object.entries(hosts).map(([h, c]) => (c.read ? `${h} ${c.oursOutside} / ${c.new24h}` : `${h} not read (${c.why})`));
  return `Ours outside the root / new in the last 24 h — ${parts.join(' · ') || 'no machine read'}`;
}
