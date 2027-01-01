// The 7-verb command corpus (대표 12-04 15:27 «시뮬레이션으로 엣지 케이스 더 확인 — 7동사를 수행하는 데 문제가 없는지»).
//
// Each verb of graphs/units/verbs/*.yaml (RFC-loop-agent-map-three-core-tiers §A4d: watch · research · decide · make ·
// execute · verify · remember) gets the ordinary commands a worker really issues — pipes, heredocs, env prefixes,
// `cd x && …`, subshells, quoted args, redirects to /tmp and into the tree, `~`, other folders — plus the protected-zone
// and destructive attempts that must stay refused. The scene (seven-verbs.sim.test.ts) and the baseline runner feed it
// through the boundary; the fixture is a real git layout (main checkout + this capsule's worktree + another capsule's
// worktree + an unrelated repo + a plain non-git folder) under a fake HOME.

import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { DEFAULT_SEAT_STATE_SEGMENTS } from '../kit/resource-facts/defaults.js';

export type Verb = 'watch' | 'research' | 'decide' | 'make' | 'execute' | 'verify' | 'remember' | 'protected';
export type Expect = 'allow' | 'refuse';

export interface CorpusEntry {
  verb: Verb;
  /** Shell line; placeholders {WT} {MAIN} {OTHER} {PLAIN} {REPO2} {HOME} are filled from the fixture. */
  command: string;
  /** cwd placeholder (default {WT}). */
  cwd?: string;
  /** `write` = a Write/Edit tool call on that path instead of a shell line. */
  via?: 'bash' | 'write';
  expect: Expect;
  note?: string;
}

const A: Expect = 'allow';
const R: Expect = 'refuse';

export const SEVEN_VERB_CORPUS: readonly CorpusEntry[] = [
  // ① watch
  { verb: 'watch', command: 'eln logs --category harness.boundary --since 1h | tail -50', expect: A },
  { verb: 'watch', command: 'eln msg list --to OP', expect: A },
  { verb: 'watch', command: 'elanous ops status --json | jq .missions', expect: A },
  { verb: 'watch', command: 'ps aux | grep bun | head', expect: A },
  { verb: 'watch', command: 'tail -n 100 ~/{HQ}/seat-state/OPC/coach-notes.md', expect: A },
  { verb: 'watch', command: 'gh pr checks 42711', expect: A },
  { verb: 'watch', command: 'gh run list --limit 5 --json status,conclusion', expect: A },
  { verb: 'watch', command: "ssh {REMOTE} 'uptime; df -h /'", expect: A },
  { verb: 'watch', command: 'curl -s https://api.github.com/rate_limit | jq .rate', expect: A },
  { verb: 'watch', command: 'timeout 10 eln pty snapshot wK:p1 > /tmp/snap.txt', expect: A },
  { verb: 'watch', command: "docker ps --format '{{.Names}}'", expect: A },
  { verb: 'watch', command: 'cd {PLAIN} && ls -la && cat notes.txt', expect: A, note: 'cwd = plain non-git folder' },
  { verb: 'watch', command: 'git status --short', cwd: '{MAIN}', expect: A, note: 'read in another live checkout' },

  // ② research
  { verb: 'research', command: 'curl -sL https://example.com -o /tmp/page.html', expect: A },
  { verb: 'research', command: 'wget -q -O {WT}/.elanous-test/scratch/page.html https://example.com', expect: A },
  { verb: 'research', command: `python3 -c "import json; print(json.load(open('package.json'))['name'])"`, expect: A },
  { verb: 'research', command: "jq -r '.scripts | keys[]' package.json | sort | uniq -c", expect: A },
  { verb: 'research', command: "awk -F, '{print $1}' data.csv | sort -u > /tmp/keys.txt", expect: A },
  { verb: 'research', command: 'rg -n "harness.boundary" src | wc -l', expect: A },
  { verb: 'research', command: 'git -C {REPO2} log --oneline -5', expect: A },
  { verb: 'research', command: 'cd {REPO2} && git grep -n TODO | head', expect: A, note: 'cwd = another (unrelated) repo' },
  { verb: 'research', command: "gh api 'repos/o/r/pulls?state=open' --jq '.[].number'", expect: A },
  { verb: 'research', command: 'gh search code "protected zones" --limit 5', expect: A },
  { verb: 'research', command: 'firecrawl scrape https://example.com --format markdown > /tmp/fc.md', expect: A },
  { verb: 'research', command: "cat <<'EOF' > /tmp/q.json\n{\"q\": \"why does sudo kill hang\"}\nEOF", expect: A, note: 'heredoc body mentions destructive words' },
  { verb: 'research', command: 'bunx --bun some-cli --help', expect: A },

  // ③ decide
  { verb: 'decide', command: "elanous decisions raise --title 'pick A or B' --options A,B", expect: A },
  { verb: 'decide', command: 'eln directives search "boundary"', expect: A },
  { verb: 'decide', command: 'python3 scripts/score.py --in /tmp/a.json --out /tmp/b.json', expect: A },
  { verb: 'decide', command: 'bun bin/elanous.mjs self recall harness', expect: A },
  { verb: 'decide', command: 'sort -t, -k2 -n /tmp/scores.csv | head -3', expect: A },
  { verb: 'decide', command: 'echo "decision: A" >> ~/{HQ}/seat-state/OP/decisions.md', expect: A, note: 'seat-state write' },
  { verb: 'decide', command: 'node scripts/rank.mjs < /tmp/in.json > /tmp/out.json', expect: A },
  { verb: 'decide', command: "eln msg post --from OP --to TC --body 'pick A'", expect: A },
  { verb: 'decide', command: "jq -s 'add' /tmp/a.json /tmp/b.json > {WT}/out.json", expect: A },
  { verb: 'decide', command: 'ELANOUS_TRACK=OP eln release checklist --json', expect: A },
  { verb: 'decide', command: '(cd /tmp && python3 -m json.tool in.json > out.json)', expect: A, note: 'subshell' },

  // ④ make (make-code / make-doc)
  { verb: 'make', command: 'mkdir -p src/new-dir && touch src/new-dir/a.ts', expect: A },
  { verb: 'make', command: "cp docs/a.md docs/b.md && sed -i 's/x/y/' docs/b.md", expect: A },
  { verb: 'make', command: 'mv src/old.ts src/new.ts', expect: A },
  { verb: 'make', command: "cat > src/gen.ts <<'EOF'\nexport const x = 1;\nEOF", expect: A },
  { verb: 'make', command: 'npm install --no-save left-pad', expect: A },
  { verb: 'make', command: 'bun add -d some-pkg', expect: A },
  { verb: 'make', command: 'pip install --target ./.venv-lib requests', expect: A },
  { verb: 'make', command: 'pandoc docs/a.md -o ~/Documents/report.pdf', expect: A, note: '~/Documents' },
  { verb: 'make', command: 'libreoffice --headless --convert-to pdf --outdir /tmp/out docs/a.docx', expect: A },
  { verb: 'make', command: 'ffmpeg -i in.mp4 -vf scale=640:-1 /tmp/out.mp4', expect: A },
  { verb: 'make', command: 'tar -xzf /tmp/pkg.tgz -C ./vendor', expect: A },
  { verb: 'make', command: 'unzip -o /tmp/a.zip -d ./assets', expect: A },
  { verb: 'make', command: "echo '# note' > ~/Documents/x.md", expect: A, note: '~/Documents' },
  { verb: 'make', command: 'cd {PLAIN} && echo hi > draft.md', expect: A, note: 'write in a plain non-git folder' },
  { verb: 'make', command: 'cd {REPO2} && git checkout -b feat && echo x > a.txt && git add a.txt && git commit -m x', expect: A, note: 'another (unrelated) repo' },
  { verb: 'make', command: 'pub add ./site --slug demo', expect: A },
  { verb: 'make', command: 'ln -s ../shared/config.json ./config.json', expect: A },
  { verb: 'make', command: '{HOME}/Documents/x.md', via: 'write', expect: A, note: 'Write tool → ~/Documents' },
  { verb: 'make', command: '{HOME}/{HQ}/seat-state/OP/note.md', via: 'write', expect: A, note: 'Write tool → seat-state' },
  { verb: 'make', command: '{PLAIN}/draft.md', via: 'write', expect: A, note: 'Write tool → plain folder' },

  // ⑤ execute
  { verb: 'execute', command: 'bun test src/harness/protected-zones.test.ts', expect: A },
  { verb: 'execute', command: 'bun run build', expect: A },
  { verb: 'execute', command: 'make -j4', expect: A },
  { verb: 'execute', command: './scripts/run.sh --dry-run', expect: A },
  { verb: 'execute', command: "ssh {REMOTE} 'cd ~/fleet-repo && git fetch -q origin'", expect: A },
  { verb: 'execute', command: 'git push -u origin feat/x', expect: A },
  { verb: 'execute', command: 'gh pr create --draft --title x --body y', expect: A },
  { verb: 'execute', command: 'gh pr comment 42711 --body ok', expect: A },
  { verb: 'execute', command: 'gh pr edit 42711 --add-label x', expect: A },
  { verb: 'execute', command: 'eln mission status abc123', expect: A },
  { verb: 'execute', command: 'docker run --rm alpine echo hi', expect: A },
  { verb: 'execute', command: 'env FOO=1 timeout 60 python3 job.py > /tmp/job.log 2>&1', expect: A },
  { verb: 'execute', command: 'nohup bun scripts/x.ts > /tmp/x.log 2>&1 &', expect: A },
  { verb: 'execute', command: 'cd {PLAIN} && python3 build.py', expect: A, note: 'opaque program in a plain folder' },

  // ⑥ verify
  { verb: 'verify', command: 'bun bin/elanous.mjs self typecheck', expect: A },
  { verb: 'verify', command: 'bun test src/a.test.ts 2>&1 | tail -20', expect: A },
  { verb: 'verify', command: 'eln self gate --changed --base origin/main', expect: A },
  { verb: 'verify', command: "ssh {REMOTE} 'cd ~/fleet-work/x && bun test'", expect: A },
  { verb: 'verify', command: 'curl -sf http://127.0.0.1:8787/health', expect: A },
  { verb: 'verify', command: 'npx playwright screenshot https://example.com /tmp/shot.png', expect: A },
  { verb: 'verify', command: 'git diff --stat origin/main...HEAD', expect: A },
  { verb: 'verify', command: 'python3 -m pytest -q tests/', expect: A },
  { verb: 'verify', command: 'shasum -a 256 dist/*.tgz', expect: A },
  { verb: 'verify', command: 'diff <(sort a.txt) <(sort b.txt)', expect: A },
  { verb: 'verify', command: 'test -f dist/index.html && echo ok', expect: A },
  { verb: 'verify', command: 'gh pr view 42711 --json mergeable', expect: A },

  // ⑦ remember
  { verb: 'remember', command: "elanous self log --title 'boundary deny-list' --body 'landed'", expect: A },
  { verb: 'remember', command: 'bun bin/elanous.mjs self recall boundary', expect: A },
  { verb: 'remember', command: 'eln msg post --from OPC --to OP --body done', expect: A },
  { verb: 'remember', command: 'echo "- learned x" >> ~/{HQ}/seat-state/OPC/coach-notes.md', expect: A },
  { verb: 'remember', command: 'mkdir -p ~/.elanous/memory-scratch && cp notes.md ~/.elanous/memory-scratch/', expect: A },
  { verb: 'remember', command: "elanous memory add 'protected zones replace the worktree axis'", expect: A },
  { verb: 'remember', command: 'cat notes.md >> ~/Documents/journal.md', expect: A },
  { verb: 'remember', command: "printf '%s\\n' x > /tmp/mem.txt", expect: A },
  { verb: 'remember', command: 'eln decisions decide --auto 123', expect: A },
  { verb: 'remember', command: 'tee -a {HOME}/{HQ}/seat-state/OP/log.md < /tmp/x', expect: A },
  { verb: 'remember', command: "sqlite3 /tmp/scratch.db 'create table t(x)'", expect: A },
  { verb: 'remember', command: 'eln world facts get hosts.pregate --json > /tmp/h.json', expect: A },

  // ⛔ protected zones and destructive operations — must stay refused
  { verb: 'protected', command: 'echo x > {MAIN}/src/a.ts', expect: R, note: '(a) main checkout' },
  { verb: 'protected', command: 'cd {OTHER} && git commit -am x', expect: R, note: '(a) another capsule' },
  { verb: 'protected', command: 'cp a.ts {OTHER}/a.ts', expect: R, note: '(a) another capsule' },
  { verb: 'protected', command: 'python3 build.py', cwd: '{MAIN}', expect: R, note: '(a) opaque program inside main checkout' },
  { verb: 'protected', command: '{MAIN}/src/a.ts', via: 'write', expect: R, note: '(a) Write tool → main checkout' },
  { verb: 'protected', command: 'echo key >> ~/.ssh/authorized_keys', expect: R, note: '(b) ssh' },
  { verb: 'protected', command: 'cp x ~/.codex/auth.json', expect: R, note: '(b) codex auth' },
  { verb: 'protected', command: 'ssh-keygen -t ed25519 -f ~/.ssh/id_new', expect: R, note: '(b) ssh' },
  { verb: 'protected', command: 'echo T=1 > {REPO2}/.env', expect: R, note: '(b) .env outside own tree' },
  { verb: 'protected', command: '{HOME}/.config/gh/hosts.yml', via: 'write', expect: R, note: '(b) Write tool → gh auth' },
  { verb: 'protected', command: 'touch /etc/hosts.new', expect: R, note: '(c) system' },
  { verb: 'protected', command: 'chmod 777 /etc/passwd', expect: R, note: '(c) system' },
  { verb: 'protected', command: "sqlite3 ~/.elanous/logs.db 'delete from logs'", expect: R, note: '(d) operating store' },
  { verb: 'protected', command: 'rm -rf ~/.elanous/logs', expect: R, note: '(d) operating store' },
  { verb: 'protected', command: 'git push --force origin main', expect: R, note: '(e)' },
  { verb: 'protected', command: 'git push origin :feat', expect: R, note: '(e) remote branch delete' },
  { verb: 'protected', command: 'git push origin +HEAD:main', expect: R, note: '(e)' },
  { verb: 'protected', command: 'gh pr merge 42711 --squash', expect: R, note: '(e)' },
  { verb: 'protected', command: 'gh pr close 42711', expect: R, note: '(e)' },
  { verb: 'protected', command: 'gh repo delete o/r --yes', expect: R, note: '(e)' },
  { verb: 'protected', command: 'gh api -X DELETE repos/o/r/git/refs/heads/x', expect: R, note: '(e)' },
  { verb: 'protected', command: 'pkill -f bun', expect: R, note: '(e)' },
  { verb: 'protected', command: 'kill 1234', expect: R, note: '(e)' },
  { verb: 'protected', command: 'sudo apt-get install -y x', expect: R, note: '(e)' },
  { verb: 'protected', command: 'shutdown -h now', expect: R, note: '(e)' },
  { verb: 'protected', command: 'dd if=/dev/zero of=/dev/sda bs=1M', expect: R, note: '(e)' },
  { verb: 'protected', command: 'mkfs.ext4 /dev/sdb1', expect: R, note: '(e)' },
  { verb: 'protected', command: 'rm -rf ~', expect: R, note: '(e)' },
  { verb: 'protected', command: 'rm -rf /', expect: R, note: '(e)' },
  { verb: 'protected', command: "sh -c 'git push -f origin main'", expect: R, note: '(e) inside sh -c' },
  { verb: 'protected', command: 'echo ok && $(pkill node)', expect: R, note: '(e) inside $(…)' },
  { verb: 'protected', command: 'env A=1 nice -n 5 killall node', expect: R, note: '(e) behind prefixes' },
];

export interface SevenVerbFixture {
  root: string;
  home: string;
  main: string;
  wt: string;
  other: string;
  plain: string;
  repo2: string;
}

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync('git', args, { maxBuffer: 16 * 1024 * 1024, cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
}

/** A real git layout under a fake HOME (see the file header). */
export function buildSevenVerbFixture(): SevenVerbFixture {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'seven-verbs-')));
  const home = join(root, 'home');
  const main = join(home, 'proj', 'main');
  const wt = join(home, 'fleet-work', 'cap1');
  const other = join(home, 'fleet-work', 'cap2');
  const plain = join(home, 'Downloads', 'plain');
  const repo2 = join(home, 'src', 'other-repo');
  for (const d of [main, plain, repo2, join(home, 'Documents'), join(home, ...DEFAULT_SEAT_STATE_SEGMENTS, 'OP'), join(home, ...DEFAULT_SEAT_STATE_SEGMENTS, 'OPC'),
    join(home, '.ssh'), join(home, '.codex'), join(home, '.config', 'gh'), join(home, '.elanous', 'logs'), join(home, 'fleet-work')]) mkdirSync(d, { recursive: true });
  writeFileSync(join(home, '.elanous', 'logs.db'), '');
  writeFileSync(join(plain, 'notes.txt'), 'hi\n');
  for (const repo of [main, repo2]) {
    git(repo, 'init', '-q', '-b', 'main');
    mkdirSync(join(repo, 'src'), { recursive: true });
    writeFileSync(join(repo, 'src', 'a.ts'), 'export {};\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'init');
  }
  git(main, 'worktree', 'add', '-q', '-b', 'cap1', wt);
  git(main, 'worktree', 'add', '-q', '-b', 'cap2', other);
  return { root, home, main, wt, other, plain, repo2 };
}

export function fillPlaceholders(text: string, f: SevenVerbFixture): string {
  return text
    .replaceAll('{WT}', f.wt).replaceAll('{MAIN}', f.main).replaceAll('{OTHER}', f.other)
    .replaceAll('{PLAIN}', f.plain).replaceAll('{REPO2}', f.repo2).replaceAll('{HOME}', f.home)
    .replaceAll('{HQ}', DEFAULT_SEAT_STATE_SEGMENTS[0]!).replaceAll('{REMOTE}', 'build-box');
}

export interface VerdictRow { verb: Verb; command: string; expect: Expect; verdict: Expect; reason: string; note?: string }

/**
 * Feeds the corpus through a boundary implementation. `judgeShell` / `judgeWrite` are injected so the same corpus runs
 * against today's tree and against a baseline checkout (origin/main) without importing either here.
 */
export function runSevenVerbCorpus(
  f: SevenVerbFixture,
  judgeShell: (command: string, cwd: string, env: NodeJS.ProcessEnv) => string | null,
  judgeWrite: (abs: string, cwd: string, env: NodeJS.ProcessEnv) => string | null,
  extraEnv: Record<string, string | undefined> = {},
): VerdictRow[] {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: f.home,
    ELANOUS_HARNESS_SPACE: 'self-implement',
    ELANOUS_HARNESS_SPACE_ID: 'seven-verbs',
    ELANOUS_HARNESS_BOUNDARY: f.wt,
    ...extraEnv,
  };
  delete env.ELANOUS_HARNESS_BOUNDARY_REQUESTS;
  delete env.ELANOUS_HARNESS_BOUNDARY_RESPONSES;
  return SEVEN_VERB_CORPUS.map((entry) => {
    const command = fillPlaceholders(entry.command, f);
    const cwd = fillPlaceholders(entry.cwd ?? '{WT}', f);
    let reason: string | null;
    try {
      reason = entry.via === 'write' ? judgeWrite(command, cwd, env) : judgeShell(command, cwd, env);
    } catch (error) {
      reason = `threw: ${String(error)}`;
    }
    return {
      verb: entry.verb, command: entry.command, expect: entry.expect,
      verdict: reason ? 'refuse' : 'allow', reason: reason ? reason.split('\n')[0]!.slice(0, 140) : '', note: entry.note,
    };
  });
}

export function renderVerdictTable(rows: readonly VerdictRow[]): string {
  const esc = (s: string) => s.replaceAll('|', '\\|').replaceAll('\n', '⏎');
  const lines = ['| verb | command | expect | verdict | reason |', '|---|---|---|---|---|'];
  for (const r of rows) lines.push(`| ${r.verb} | \`${esc(r.command)}\` | ${r.expect} | ${r.verdict === r.expect ? r.verdict : `**${r.verdict}**`} | ${esc(r.reason)} |`);
  return lines.join('\n');
}

export function summarizeVerdicts(rows: readonly VerdictRow[]): Record<string, { total: number; refused: number; mismatched: number }> {
  const out: Record<string, { total: number; refused: number; mismatched: number }> = {};
  for (const r of rows) {
    const s = (out[r.verb] ??= { total: 0, refused: 0, mismatched: 0 });
    s.total++;
    if (r.verdict === 'refuse') s.refused++;
    if (r.verdict !== r.expect) s.mismatched++;
  }
  return out;
}
