#!/usr/bin/env bun
// IOS-BUILD-CHECK — compiles the iPhone app on a Mac: main after each change of apps/ios, and each open pull request that touches it, merged
// with today's main. One at a time: a visit collects the build that ran and starts the next one.
//   bun src/kit/ios-build/index.ts --state-dir <dir> [--part mac-helper] [--dry-run]
// Red is said on that pull request and holds that one alone, until its next head. When main itself is red, no pull request is held for it: the seat
// OP gets one mail, and main's repair goal is made by the door of every main that does not build (land-graph/train/broken-main.ts).
// MAC-HELPER-BUILD-CHECK — the same visit with `--part mac-helper`: the native parts of the Mac app (the screen-control helper and the finger part).
// On 12-31 the helper did not compile for seven hours while the desktop check of main was green: that one runs on Linux, where there is no Swift.
// A Mac that is away, busy or full, or a build that ended without an error in our code, is «not measured»: that holds nothing.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import type { BrokenMain } from '../../land-graph/train/broken-main.js';

const MINUTE = 60_000, KEPT = 300; // not-policy: answers kept, far more than there are open pull requests
export const MARK = '[ios-build]';

export interface Policy {
  readonly host: string; readonly folder: string; readonly min_free_gb: number; readonly max_run_min: number;
  readonly tries: number; readonly retry_min: number; readonly main_again_min: number; readonly list_max_age_min: number;
  /** main is compiled again after so many hours although nothing changed: the Mac's own tools change too. Absent = only after a change. */ readonly main_fresh_hours?: number;
}
/** What is compiled. `paths` = the sources sent to the Mac; a change in one of them asks for a build. */
export interface Part {
  readonly mark: string; readonly policy: string; readonly what: BrokenMain; readonly name: string; readonly paths: readonly string[]; readonly done: string;
  readonly judge: (out: string) => Answer; readonly script: (policy: Policy, tree: string) => string;
}
/** One content of the part to compile. `pr` 0 = main. */
export interface Want { readonly pr: number; readonly head: string; readonly tree: string }
export interface Answer { readonly verdict: 'green' | 'red' | 'unmeasured'; readonly why: string }
interface Kept extends Answer { readonly at: number; readonly tries: number }
export interface State { answers: Record<string, Kept>; running?: Want & { readonly host: string; readonly at: number }; said: Record<string, string>; /** when the repair of main was last asked for */ asked?: number }

const numberIn = (out: string) => (name: string): number | null => { const m = new RegExp(`^${name} (\\d+)$`, 'm').exec(out); return m ? Number(m[1]) : null; };
/** A build error of our code names a file of ours; a full disk or a package that was not fetched does not. */
const errorsIn = (out: string, ours: RegExp): string[] => [...new Set(out.split('\n').map(line => ours.exec(line.replace(/\u001b\[[0-9;]*m/g, ''))?.[1]).filter((line): line is string => !!line))];

/** What the Mac wrote about the native parts of the Mac app. */
export function judgeMac(out: string): Answer {
  const rc = numberIn(out)('rc'), errors = errorsIn(out, /(?:^|\/)(apps\/desktop\/\S+?:\d+(?::\d+)?: error: .*|mac-touch\.node names private parts of macOS.*)$/);
  if (rc === null) return { verdict: 'unmeasured', why: 'the build left no answer' };
  if (rc === 0) return { verdict: 'green', why: '' };
  return errors.length ? { verdict: 'red', why: errors.slice(0, 8).join('\n') } : { verdict: 'unmeasured', why: `the build ended with ${rc} and named no file of ours` };
}

/** What the Mac wrote about one build. Xcode calls a build without the sentences of Siri a success, so these are looked at by themselves. */
export function judge(out: string): Answer {
  const number = numberIn(out), rc = number('rc'), sentences = number('sentences'), dropped = number('dropped');
  if (rc === null || sentences === null || dropped === null) return { verdict: 'unmeasured', why: 'the build left no answer' };
  const errors = errorsIn(out, /(?:^|\/)(apps\/ios\/\S+?:\d+(?::\d+)?: error: .*)$/);
  if (rc !== 0) return errors.length ? { verdict: 'red', why: errors.slice(0, 8).join('\n') } : { verdict: 'unmeasured', why: `the build ended with ${rc} and named no file of ours` };
  if (dropped > 0 || sentences === 0) return { verdict: 'red', why: 'The app compiles, but Apple\'s tool dropped every sentence for Siri («Could not archive SSU artifacts»). A phrase may hold the name of the app and one entity, no free words.' };
  return { verdict: 'green', why: '' };
}

/** main first, then the newest pull request. An answer without a verdict is asked again later, a few times. */
export function nextOf(wants: readonly Want[], state: State, policy: Policy, now: number): Want | null {
  return [...wants].sort((a, b) => (a.pr === 0 ? -1 : b.pr === 0 ? 1 : b.pr - a.pr)).find(({ pr, tree }) => {
    const answer = state.answers[tree];
    if (pr === 0 && answer && policy.main_fresh_hours && now - answer.at >= policy.main_fresh_hours * 60 * MINUTE) return true;
    return !answer || (answer.verdict === 'unmeasured' && answer.tries < policy.tries && now - answer.at >= policy.retry_min * MINUTE);
  }) ?? null;
}

export interface Ports {
  readonly wants: () => Want[];
  /** 'started', or why not. */
  readonly start: (want: Want) => string;
  /** null: still running or not reached. */
  readonly collect: (want: Want, host: string) => string | null;
  readonly comment: (pr: number, text: string) => boolean;
  /** Holds this pull request until its next head, unless somebody holds it already. */
  readonly hold: (pr: number, head: string, reason: string) => void;
  /** Takes away a hold of this check, never another one. */
  readonly unhold: (pr: number) => void;
  /** One mail to the seat OP inside headquarters. */
  readonly tell: (text: string) => boolean;
  /** Makes, or sends again, the goal that repairs main. */
  readonly repair: (head: string, why: string) => Promise<void>;
  readonly repaired: (head: string) => Promise<void>;
  readonly now: () => number;
}

export async function visit(state: State, policy: Policy, ports: Ports, part: Part = PARTS.ios): Promise<string> {
  const now = ports.now(), notes: string[] = [];
  if (!policy.host) return 'off: no host';
  if (state.running) {
    const { tree, at, host, pr } = state.running, out = ports.collect(state.running, host), late = now - at > (policy.max_run_min + 5) * MINUTE;
    if (out === null && !late) notes.push(`running ${pr ? `#${pr}` : 'main'}`);
    else {
      const answer: Answer = out === null ? { verdict: 'unmeasured', why: 'the Mac did not answer in time' } : part.judge(out);
      state.answers[tree] = { ...answer, at: now, tries: state.answers[tree]?.verdict === 'unmeasured' ? state.answers[tree]!.tries + 1 : 1 };
      delete state.running; notes.push(`${pr ? `#${pr}` : 'main'} ${answer.verdict}`);
    }
  }
  const wants = ports.wants(), main = wants.find(({ pr }) => pr === 0), mainAnswer = main && state.answers[main.tree];
  try {
    if (main && mainAnswer?.verdict === 'red' && now - (state.asked ?? -Infinity) >= policy.main_again_min * MINUTE) { await ports.repair(main.head, mainAnswer.why); state.asked = now; }
    if (main && mainAnswer?.verdict === 'green') { if (state.asked !== undefined) await ports.repaired(main.head); delete state.asked; delete state.said.main; }
  } catch (error) { notes.push(`the repair door did not answer: ${error instanceof Error ? error.message : 'unknown'}`); } // asked again at the next visit
  if (main && mainAnswer?.verdict === 'red' && state.said.main !== main.tree
    && ports.tell(`${part.mark} main does not build ${part.name} (${main.head.slice(0, 12)}). ${state.asked === undefined ? 'Its repair goal could not be made yet' : 'Its repair goal is made'}; no landing waits for it.\n${mainAnswer.why}`)) state.said.main = main.tree;
  for (const { pr, head, tree } of wants) {
    const answer = state.answers[tree];
    if (!pr || !answer) continue;
    if (answer.verdict === 'green') { ports.unhold(pr); delete state.said[pr]; continue; }
    // Only what this pull request adds counts against it: main has to be green, and read.
    if (answer.verdict !== 'red' || mainAnswer?.verdict !== 'green' || state.said[pr] === head) continue;
    if (!ports.comment(pr, `${part.mark} Not built with this change: ${part.name} (${head.slice(0, 12)}, merged with today's main):\n\n\`\`\`\n${answer.why}\n\`\`\`\n\nmain itself builds. This pull request alone waits; the next head is read by itself.`)) continue;
    ports.hold(pr, head, `${part.mark} ${part.name} does not build with this head; the errors stand in the comment`);
    state.said[pr] = head;
  }
  const open = new Set(wants.map(({ pr }) => String(pr)));
  for (const key of Object.keys(state.said)) if (key !== 'main' && !open.has(key)) delete state.said[key];
  if (!state.running) {
    const next = nextOf(wants, state, policy, now), name = next?.pr ? `#${next.pr}` : 'main', how = next ? ports.start(next) : 'nothing to build';
    if (next && how === 'started') state.running = { ...next, host: policy.host, at: now };
    notes.push(next ? `${name} ${how === 'started' ? how : `not measured: ${how}`}` : how);
  }
  state.answers = Object.fromEntries(Object.entries(state.answers).sort(([, a], [, b]) => b.at - a.at).slice(0, KEPT));
  return notes.join(' · ');
}

// ── the real ports ──────────────────────────────────────────────────────────

const quoted = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;

/** Runs on the Mac, for the native parts of the Mac app: the two build scripts of the app packer, from nothing each time (seconds). Apple's command line tools are enough. */
export const macStartScript = (policy: Policy, tree: string): string => `
d="$HOME/${policy.folder}"; mkdir -p "$d" && cd "$d" || exit 1
command -v swift >/dev/null && swift --version >/dev/null 2>&1 || { echo "no Swift"; exit 0; }
[ -s pid ] && kill -0 "$(cat pid)" 2>/dev/null && { echo "a build is running"; exit 0; }
[ "$(df -g . | awk 'NR==2{print $4}')" -ge ${policy.min_free_gb} ] || { echo "too little room"; exit 0; }
rm -rf src out && mkdir src && tar -x -C src || { echo "the source did not arrive"; exit 0; }
cat > build.sh <<'BUILD'
export PATH="$HOME/.local/share/elanous/bin:$HOME/.bun/bin:$PATH"; rc=0; : > log
for one in build-mac-hand build-mac-touch; do perl -e 'alarm shift; exec @ARGV' ${policy.max_run_min * 60} bun src/apps/desktop/scripts/$one.ts --arch arm64 >> log 2>&1 || rc=$?; done
{ echo "tree $1"; echo "rc $rc"; grep -E "error:|names private parts" log | sort -u | head -40; } > out.part; mv out.part out
BUILD
nohup nice bash build.sh ${tree} </dev/null >/dev/null 2>&1 & echo $! > pid; echo started`;

/** Runs on the Mac. The tar of apps/ios comes on standard input; only files whose content changed are touched, so that a second build is short. */
export const startScript = (policy: Policy, tree: string): string => `
d="$HOME/${policy.folder}"; mkdir -p "$d" && cd "$d" || exit 1
command -v xcodebuild >/dev/null && xcodebuild -version >/dev/null 2>&1 || { echo "no Xcode"; exit 0; }
[ -s pid ] && kill -0 "$(cat pid)" 2>/dev/null && { echo "a build is running"; exit 0; }
ps -axo comm=,command= | awk '$1 ~ /xcodebuild$/ && / archive( |$)/ { found = 1 } END { exit !found }' && { echo "an archive is being made"; exit 0; }
[ "$(df -g . | awk 'NR==2{print $4}')" -ge ${policy.min_free_gb} ] || { echo "too little room"; exit 0; }
rm -rf in out && mkdir in && tar -x -C in && mkdir -p src/apps/ios && rsync -rlc --delete in/apps/ios/ src/apps/ios/ && rm -rf in || { echo "the source did not arrive"; exit 0; }
cat > build.sh <<'BUILD'
perl -e 'alarm shift; exec @ARGV' ${policy.max_run_min * 60} xcodebuild -project src/apps/ios/ElanousiOS/ElanousiOS.xcodeproj -scheme ElanousiOS -configuration Debug -destination generic/platform=iOS -derivedDataPath dd CODE_SIGNING_ALLOWED=NO build > log 2>&1; rc=$?
app=dd/Build/Products/Debug-iphoneos/ElanousiOS.app; dropped=$(grep -c "Could not archive SSU" log)
[ "$dropped" = 0 ] || rm -rf "$app"/*.lproj/nlu.appintents
{ echo "tree $1"; echo "rc $rc"; echo "dropped $dropped"; echo "sentences $(ls "$app"/*.lproj/nlu.appintents/nlu.lzfse 2>/dev/null | wc -l | tr -d ' ')"; grep "error:" log | sort -u | head -40; } > out.part; mv out.part out
BUILD
nohup nice bash build.sh ${tree} </dev/null >/dev/null 2>&1 & echo $! > pid; echo started`;

export const PARTS: { readonly ios: Part; readonly 'mac-helper': Part } = {
  ios: { mark: MARK, policy: 'ios-build-check.yaml', what: 'ios-build', name: 'the iPhone app', paths: ['apps/ios'], judge, script: startScript,
    done: 'Make the iPhone app of main build again. The evidence names the file and the line; a server has no Xcode, so read the Swift code, and mind that the share sheet, the notice part and ElanousiOSKitTests are built from links to some files of the app. '
          + 'Repair the cause and take no feature out. The pull request is compiled by IOS-BUILD-CHECK on a Mac, which comments on it when it is still red. If main already builds, say so with the commit.' },
  'mac-helper': { mark: '[mac-helper-build]', policy: 'mac-helper-check.yaml', what: 'mac-helper-build', name: 'the screen-control helper of the Mac app', judge: judgeMac, script: macStartScript,
    // The windows folder beside them is C#, built elsewhere.
    paths: ['apps/desktop/native/mac-hand', 'apps/desktop/native/mac-touch', 'apps/desktop/scripts/build-mac-hand.ts', 'apps/desktop/scripts/build-mac-touch.ts', 'graphs/policies/desktop-release-assets.yaml'],
    done: 'Make the native parts of the Mac app build again (apps/desktop/native/mac-hand and mac-touch): the packer of the Mac app stops without them, so no Mac version can go out. The evidence names the file and the line; '
      + 'a server has no Swift, so read the code. Repair the cause and take no feature out. The pull request is compiled by MAC-HELPER-BUILD-CHECK on a Mac, which comments on it when it is still red. If main already builds, say so with the commit.' },
};

function livePorts(part: Part, policy: Policy, stateRoot: string, dryRun: boolean, lib: Awaited<ReturnType<typeof library>>): Ports {
  const { root, slug } = lib.repo.liveLandRepo();
  if (!root || !slug) throw new Error('the main repository is not there');
  const git = (args: string[]): string | null => {
    const run = spawnSync('git', args, { cwd: root, encoding: 'utf8', timeout: 20_000 });
    return run.status === 0 ? run.stdout.trim() : null;
  };
  /** The content of the part in one commit: git's own number for one path, one number over all of them for several. */
  const contentOf = (commit: string): string | null => {
    if (part.paths.length === 1) return git(['rev-parse', `${commit}:${part.paths[0]}`]);
    const rows = git(['ls-tree', commit, '--', ...part.paths]);
    return rows ? createHash('sha1').update(rows).digest('hex') : null;
  };
  const ssh = (host: string, script: string, input?: Buffer) => spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', host, `bash -c ${quoted(script)}`], { input, timeout: 90_000, encoding: 'utf8' });
  return {
    now: Date.now,
    wants: () => {
      const main = git(['rev-parse', '--verify', 'refs/remotes/origin/main^{commit}']), mainTree = main && contentOf(main);
      if (!main || !mainTree) throw new Error('main is not readable');
      const wants: Want[] = [{ pr: 0, head: main, tree: mainTree }];
      const list = lib.list.readOpenPrSnapshotFile(stateRoot, { slug, cwd: root });
      if (!list || Date.now() - list.fetchedAt > policy.list_max_age_min * MINUTE) return wants;
      for (const pr of list.prs) {
        if (pr.isCrossRepository || (pr.baseRefName ?? 'main') !== 'main' || !pr.files.some(({ path }) => part.paths.some(own => path === own || path.startsWith(`${own}/`)))) continue;
        // A head that is not here yet, or that clashes with main, is not measured.
        const merged = git(['merge-tree', '--write-tree', main, pr.headRefOid])?.split('\n')[0], tree = merged && contentOf(merged);
        if (tree && tree !== mainTree) wants.push({ pr: pr.number, head: pr.headRefOid, tree });
      }
      return wants;
    },
    start: ({ pr, head, tree }) => {
      if (dryRun) return 'dry run';
      const main = git(['rev-parse', 'refs/remotes/origin/main'])!, whole = pr ? git(['merge-tree', '--write-tree', main, head])?.split('\n')[0] : main;
      if (!whole || contentOf(whole) !== tree) return 'main moved';
      const tar = spawnSync('git', ['archive', whole, ...part.paths], { cwd: root, timeout: 30_000, maxBuffer: 1 << 29 }); // not-policy: the source is about 20 MB
      if (tar.status !== 0) return 'the source was not packed';
      const run = ssh(policy.host, part.script(policy, tree), tar.stdout);
      return run.stdout?.trim().split('\n').pop() || `${policy.host} was not reached`;
    },
    collect: ({ tree }, host) => { const out = ssh(host, `cat "$HOME/${policy.folder}/out" 2>/dev/null`).stdout ?? ''; return out.startsWith(`tree ${tree}\n`) ? out : null; },
    comment: (pr, text) => dryRun || lib.gh.runGhCliWithResult(['api', '-X', 'POST', `repos/${slug}/issues/${pr}/comments`, '-f', `body=${text}`], { cwd: root }).ok,
    hold: (pr, head, reason) => { if (!dryRun && (lib.land.readHolds(stateRoot)[String(pr)]?.reason ?? part.mark).startsWith(part.mark)) lib.land.setHold(stateRoot, pr, reason, 'OP', new Date(), [{ kind: 'new-head', head }]); },
    unhold: pr => { if (!dryRun) lib.land.clearHold(stateRoot, pr, ({ reason }) => reason.startsWith(part.mark)); },
    tell: text => {
      if (dryRun) return true;
      const store = lib.mail.openMsgStore(join(stateRoot, 'msg', 'messages.db'));
      try { return store.post({ from: 'GUARDIAN', to: 'OP', kind: 'fail', body: text }).id > 0; } finally { store.close(); }
    },
    repair: async (head, why) => {
      if (!dryRun) await lib.broken.reportBrokenMain(stateRoot, { what: part.what, line: `Main cannot build ${part.name}`, head, evidence: why, done: part.done }, Date.now());
    },
    repaired: async head => { if (!dryRun) await lib.broken.brokenMainFixed(stateRoot, part.what, `${part.name} builds at ${head}`, Date.now()); },
  };
}

const library = async () => ({
  repo: await import('../../land-graph/land-repo.js'), land: await import('../../land-graph/land-graph.js'), gh: await import('../../git-fs/gh-cli.js'),
  list: await import('../../kit/gh-governor/open-pr-snapshot.js'), mail: await import('../../msg/msg-store.js'), broken: await import('../../land-graph/train/broken-main.js'),
});

export async function loadPolicy(stateRoot?: string, file = PARTS.ios.policy): Promise<Policy> {
  const { withOpsValues, policiesDir } = await import('../../kit/ops-values/reader.js');
  const policy = withOpsValues(file, Bun.YAML.parse(readFileSync(join(policiesDir(), file), 'utf8')), { stateRoot }) as Policy;
  // One Mac may serve two checks: its name stands in one place only.
  if (policy.host.endsWith('.yaml') && policy.host !== file) return { ...policy, host: (await loadPolicy(stateRoot, policy.host)).host };
  if (!/^[a-z0-9._-]*$/i.test(policy.host) || policy.host.startsWith('-') || !/^[a-z0-9][a-z0-9-]*$/.test(policy.folder)) throw new Error('host or folder is not a plain name');
  return policy;
}

export const readState = (path: string): State => {
  try { return JSON.parse(readFileSync(path, 'utf8')) as State; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.error('ios-build-check: the state is unreadable; starting anew'); return { answers: {}, said: {} }; }
};

if (import.meta.main) {
  const argv = process.argv.slice(2), at = argv.indexOf('--state-dir'), stateDir = at >= 0 ? argv[at + 1] : undefined, dryRun = argv.includes('--dry-run');
  const asked = argv.includes('--part') ? argv[argv.indexOf('--part') + 1] : 'ios', part = asked === 'ios' || asked === 'mac-helper' ? PARTS[asked] : undefined;
  if (!stateDir || !part) { console.error('usage: src/kit/ios-build/index.ts --state-dir <dir> [--part ios|mac-helper] [--dry-run]'); process.exit(2); }
  try {
    const stateRoot = (await import('../../instance/resolve.js')).effectiveInstanceRoot(), policy = await loadPolicy(stateRoot, part.policy), path = join(stateDir, 'state.json'), state = readState(path);
    const said = await visit(state, policy, livePorts(part, policy, stateRoot, dryRun, await library()), part);
    if (!dryRun) { mkdirSync(stateDir, { recursive: true }); writeFileSync(`${path}.tmp`, JSON.stringify(state)); renameSync(`${path}.tmp`, path); }
    console.log(`${part.policy.replace('.yaml', '')} ${new Date().toISOString()} ${said}`);
  } catch (error) { console.error(`${part.policy.replace('.yaml', '')} result=fail why=${error instanceof Error ? error.message : 'unknown'}`); process.exit(1); }
}
