// GH-DOOR-ASKS-IF-CHANGED — a read of one pull request that was answered before is asked again with «only if it changed». GitHub counts no request
// when it did not. The tag of the pull request itself is useless here: its answer carries when the repository was last pushed to, so every push changed
// the tag of every pull request (12-24: 0 of about 2,900 reads in an hour came back unchanged). The issue of the same number carries nothing of the
// repository, and a push, a title, a label, ready or a merge changes it. So the issue is asked whether anything changed, and only what follows from
// it is answered from the copy: whether it merges cleanly, its checks, its base and its counts can change without the issue, so those are read again.
// Observation: ledger rows «api rest unchanged», and `by` = the program that asked, in the sampled rows (`of: 5` = one call in five). Recovery: without a readable tag it is the plain question.
import { spawnSync } from 'node:child_process';

const ONE_PULL = /^\/?(repos\/[^/]+\/[^/]+)\/pulls\/(\d+)$/;
/** What cannot change while the issue of the pull request stays the same. */
const TOLD = /^(?:number|state|draft|merged|merged_at|closed_at|created_at|title|body|html_url|user\.login|labels|labels\.name|name|head\.sha)$/;
const JQ_WORDS = /^(?:tostring|tojson|join|map|select|test|contains|startswith|endswith|length|any|all|if|then|else|elif|end|and|or|not|null|true|false|empty|tsv|csv|json|r)$/;

/** The code of a jq filter without its text in quotes; what is put into the text by `\(…)` is code. */
function jqCode(q: string): string {
  let out = ''; const depth: number[] = []; let text = false;
  for (let i = 0; i < q.length; i++) {
    const c = q[i]!;
    if (text) {
      if (c === '\\' && q[i + 1] === '(') { depth.push(0); text = false; i++; out += ' '; }
      else if (c === '\\') i++;
      else if (c === '"') { text = false; out += ' '; }
    } else if (c === '"') { text = true; out += ' '; }
    else if (c === ')' && depth.at(-1) === 0) { depth.pop(); text = true; out += ' '; }
    else { if (depth.length && (c === '(' || c === ')')) depth[depth.length - 1]! += c === '(' ? 1 : -1; out += c; }
  }
  return out;
}
/** Does this filter print only what the issue vouches for? Any name or form not known here: no. */
export function toldByIssue(filter: string): boolean {
  let seen = 0, known = true;
  const rest = jqCode(filter).replace(/(?:\.[A-Za-z_]\w*(?:\[\])?)+/g, path => { seen++; known &&= TOLD.test(path.replace(/\[\]/g, '').slice(1)); return ' '; });
  return known && seen > 0 && !/[.${}]/.test(rest) && (rest.match(/[A-Za-z_]\w*/g) ?? []).every(w => JQ_WORDS.test(w));
}
/** `gh api repos/o/r/pulls/7 --jq <filter>` → the issue that tells whether its answer still holds. Null = ask as it is: no filter, a value the
 *  issue does not vouch for, or another option, which may change what is asked or how it is printed. */
export function issueThatTells(args: readonly string[]): string | null {
  if (args[0] !== 'api') return null;
  let issue: string | null = null, filter: string | undefined;
  for (let i = 1; i < args.length; i++) {
    const a = args[i]!, pull = ONE_PULL.exec(a);
    if (a === '--jq' || a === '-q') { if (filter !== undefined) return null; filter = args[++i]; }
    else if (a.startsWith('--jq=')) { if (filter !== undefined) return null; filter = a.slice(5); }
    else if (pull && !issue) issue = `${pull[1]}/issues/${pull[2]}`;
    else return null;
  }
  return issue && filter !== undefined && toldByIssue(filter) ? issue : null;
}
export const ifChanged = (issue: string, tag: string | undefined): string[] => ['api', issue, '-i', ...(tag ? ['-H', `If-None-Match: ${tag}`] : [])];

/** What `gh api -i` printed, without the headers it was asked for. `status` is null when there are none: then nothing is cut off. */
export function splitAnswer(out: Buffer): { status: number | null; tag?: string; body: Buffer } {
  const end = out.indexOf('\r\n\r\n'), head = end < 0 ? '' : out.subarray(0, end).toString('latin1'), status = /^HTTP\/[\d.]+ (\d{3})\b/.exec(head)?.[1];
  if (!status) return { status: null, body: out };
  const tag = /^etag: *(\S+)/im.exec(head)?.[1];
  return { status: Number(status), ...(tag ? { tag } : {}), body: out.subarray(end + 4) };
}

/** The program behind this call: the nearest script above the door in the table of processes. */
export function askerOf(pid: number, table: string): string | undefined {
  const up = new Map(table.split('\n').flatMap(l => { const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l); return m ? [[Number(m[1]), { parent: Number(m[2]), cmd: m[3]! }] as const] : []; }));
  for (let at = up.get(pid)?.parent, n = 0; at && at > 1 && n < 12; at = up.get(at)?.parent, n++) {
    const cmd = up.get(at)?.cmd ?? '';
    if (/\/gh-shim\/gh\b|(?:^|\/)elanous\.mjs gh\b|(?:^|\s|\/)eln gh\b/.test(cmd)) continue;
    // the inline text of `sh -c` names files it only mentions
    if (/^\S*(?:sh|zsh|bash) +-\w*c\b/.test(cmd)) return 'typed command';
    const file = /^(?:\S+ +)?(?:-\S+ +)*(\S+\.(?:sh|py|ts|mjs|js))(?=\s|$)/.exec(cmd)?.[1];
    if (file) return file.split('/').pop()!.slice(0, 40);
  }
  return undefined;
}
/** One call in this many looks up its program: the lookup costs 0.07 s of CPU, and HQ makes about 6,000 such calls an hour. */
export const ASKER_OF = 5;
export interface Asked { readonly by?: string; readonly of: number }
/** A sampled call always says so (`of`), also when nobody was found; the other calls have neither. */
export function sampledAsker(draw: number = Math.random(), look: () => string | undefined = liveAsker): Asked | undefined {
  if (draw * ASKER_OF >= 1) return undefined;
  const by = look();
  return { ...(by ? { by } : {}), of: ASKER_OF };
}
const liveAsker = (): string | undefined => {
  const r = spawnSync('ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8', timeout: 3_000, maxBuffer: 32 * 1024 * 1024 });
  return r.status === 0 ? askerOf(process.pid, r.stdout) : undefined;
};
