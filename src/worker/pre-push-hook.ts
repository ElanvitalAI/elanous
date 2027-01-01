// Standalone Bun hook copied to the capsule host. Git supplies the proposed object ids on stdin.
// No background worker. The ledger survives agent restarts and the pending feedback is cleared only by green.
import { appendFileSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';

const file = (name: string) => join(import.meta.dir, name);
const updates = readFileSync(0, 'utf8');
// What an earlier push left says nothing about this one, whatever refuses this one.
if (existsSync(file('mission'))) for (const old of ['waits-for-types', 'diff-refused']) rmSync(file('mission/' + old), { force: true });
if (process.argv.length > 3 && existsSync(file('previous'))) {
  // PUSH-CHECK-NOT-ITSELF: a chain that comes back to this folder would never end. It is refused, not passed: whoever sets the mark by hand only stops their own push.
  const chain = (process.env.ELANOUS_PUSH_CHECK_CHAIN ?? '').split('\n').filter(Boolean);
  if (chain.includes(import.meta.dir)) {
    console.error(`The push check in ${import.meta.dir} was called again by the check before it. Remove ${file('previous')} and push again.`);
    process.exit(1);
  }
  const prior = spawnSync(file('previous'), process.argv.slice(2).filter(arg => arg !== '--ship'), { input: updates, stdio: ['pipe', 'inherit', 'inherit'],
    env: { ...process.env, ELANOUS_PUSH_CHECK_CHAIN: [...chain, import.meta.dir].join('\n') } });
  if (prior.status !== 0) process.exit(1);
}
const { fileCap, extraFiles, errors, repairs, ratchetGuides, repairRemote, repoUrl, fetchTimeoutS, installTimeoutS, pushTypecheckTimeoutS, gitLocationEnvKeys, beforePushListS, beforePushHalves = 1 } = JSON.parse(readFileSync(file('settings.json'), 'utf8'));
const beforePushList = Number(beforePushListS) > 0 ? Number(beforePushListS) : 0;   // an older settings file names none: the list is not run
for (const key of gitLocationEnvKeys ?? []) delete process.env[key];
const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
// Git path lists can exceed the child-process pipe buffer; a private temporary file keeps the complete list.
const gitPaths = (...args: string[]) => {
  const dir = mkdtempSync(join(tmpdir(), 'elanous-repair-diff-'));
  try {
    const stdout = join(dir, 'stdout'); const stderr = join(dir, 'stderr');
    const out = openSync(stdout, 'w');
    try {
      const err = openSync(stderr, 'w');
      try {
        const result = spawnSync('git', args, { stdio: ['ignore', out, err] });
        if (result.error) throw result.error;
        if (result.status !== 0) throw Object.assign(new Error(`git diff failed: ${result.status ?? result.signal}`), { stderr: readFileSync(stderr, 'utf8') });
      } finally { closeSync(err); }
    } finally { closeSync(out); }
    return readFileSync(stdout, 'utf8').split('\0').filter(Boolean);
  } finally { rmSync(dir, { recursive: true, force: true }); }
};
const ledger = existsSync(file('ledger-path')) ? readFileSync(file('ledger-path'), 'utf8') : file('events.jsonl');
const feedback = file('feedback');
const checker = 'scripts/ci-typecheck-changed.ts';
const heads = new Set(updates.trim().split('\n').flatMap(line => {
  const [, sha, ref] = line.split(' ');
  return ref?.startsWith('refs/heads/') && sha && !/^0+$/.test(sha) ? [sha] : [];
}));

// BACKUP-BRANCH-SKIPS-TYPECHECK: the hourly clean-up saves unfinished work before it removes a folder. Nobody merges that branch, and a
// check that runs out of time loses the save. The name says it all: the host, the folder, and the first 8 digits of the pushed commit.
// A commit that also goes to any other branch is checked.
const refsOf = (head: string) => updates.trim().split('\n').map(line => line.split(' ')).filter(([, sha]) => sha === head).map(([, , ref]) => ref ?? '');
const incomplete = new Set<string>();
const backup = new Set([...heads].filter(head => refsOf(head).every(ref =>
  /^refs\/heads\/wt-backup\/[a-z0-9-]+\/[A-Za-z0-9._-]+-[0-9a-f]{8}$/.test(ref) && ref.endsWith('-' + head.slice(0, 8)))));

function refuse(head: string, output: string, kind = 'pre-push-tsc-red', fixable = true): never {
  // A test run prints a line for every test. Only the failing ones say what to repair: a passing rule must not be named as the cause.
  const lines = output.trim().split(/\r?\n/).filter(line => !line.startsWith('(pass)'));
  const failed = lines.filter(line => /error TS\d+/.test(line) || line.startsWith('(fail)'));
  const thrown = lines.filter(line => /^error: |timed out after \d+/.test(line));
  // Harvested ratchet rows carry the assertion body in `said`; keep that body instead of reducing it to the `(fail)` headline.
  // Passing rows were removed above, and the existing `errors` slice still bounds the refusal and persisted feedback.
  const diagnostics = kind === 'harvest-autopsy'
    ? [...new Set([...failed.slice(0, 1), ...lines.filter(line => line.trim() && !line.startsWith('bun ') && !line.startsWith('test '))])]
    : [...new Set([...failed, ...thrown])];
  const attempt = existsSync(ledger) ? readFileSync(ledger, 'utf8').trim().split('\n').length + 1 : 1;
  const unmeasuredLines = lines.filter(line => line.includes('tsc-baseline-unmeasured'));
  const unmeasuredResourceShortage = /slot 없음|baseline compiler slot|heap out of memory|Ineffective mark-compacts|힙 부족|ENOSPC|기준 임시 공간을 만들 수 없다|timed out/i.test(unmeasuredLines.join('\n'));
  const message = [
    kind + ' — push refused.' + (kind === 'repair-test-lost' ? ' ' + (lines[0] ?? '') : ''),
    ...(kind === 'pre-push-tsc-unmeasured' ? unmeasuredLines : diagnostics.length ? diagnostics : lines).slice(0, errors),
    ...Object.entries(ratchetGuides).filter(([name]) => lines.join('\n').toUpperCase().includes(name)).map(([name, guide]) => name + ': ' + guide),
    kind === 'pre-push-PUBLIC-EXPORT-unmeasured'
      ? 'Public export was not measured. Retry the push or hand off the process diagnostics above.'
      : kind === 'pre-push-tsc-unmeasured'
      ? (unmeasuredResourceShortage
        ? 'Baseline comparison was not measured. Retry when compiler resources are available or hand off the reason.'
        : 'Baseline comparison was not measured. Inspect the baseline compiler output above or hand off the reason.')
      : fixable && attempt <= repairs ? 'Fix these errors, commit and retry the push.' : 'Repair budget spent. Hand off the diagnostics.',
  ].join('\n');
  mkdirSync(dirname(ledger), { recursive: true });
  appendFileSync(ledger, JSON.stringify({ kind, at: new Date(), head, attempt, message }) + '\n');
  const pending = feedback + '.' + process.pid;
  writeFileSync(pending, JSON.stringify({ message, retry: fixable && attempt <= repairs, checkout: process.cwd() }));
  renameSync(pending, feedback);
  console.error(message);
  process.exit(1);
}

// SUBAGENT-RESULT-SECURITY: every pushed object, tags included, before any remembered verdict. The same body cannot fix this refusal.
if (existsSync(file('security-result'))) for (const line of updates.trim().split('\n')) {
  const head = line.split(' ')[1];
  if (!head || /^0+$/.test(head)) continue;
  let refusal: string | null;
  try {
    const { module, base, policyPath, mainUrl } = JSON.parse(readFileSync(file('security-result'), 'utf8'));
    refusal = (await import(module) as typeof import('./capsule-security-result.js')).securityResultRefusal(process.cwd(), base, head, { policyPath, mainUrl });
  } catch (error) { refusal = 'workspace-requires-child-harness: result gate unavailable: ' + String(error).split('\n')[0]; }
  if (refusal) refuse(head, refusal, 'security-result-refused', false);
}

// CODE members may publish only new branches or fast-forward updates, even with --force.
if (existsSync(file('code-deliverable'))) for (const line of updates.trim().split('\n')) {
  if (!line) continue;   // git asks the hook although the remote has the commit already: nothing is sent
  const [, head, ref, previous] = line.split(' ');
  if (!ref?.startsWith('refs/heads/') || !head || /^0+$/.test(head)) refuse(head ?? '', 'CODE cannot delete or publish non-branch refs', 'code-push-refused');
  if (previous && !/^0+$/.test(previous)) {
    try { git('merge-base', '--is-ancestor', previous, head); }
    catch { refuse(head, 'CODE cannot rewrite a remote branch', 'code-push-refused'); }
  }
}

// Pin the common ancestor for both checks. Linked worktrees share the ref namespace.
function resolveMainBase(head: string): string {
  const probe = (...args: string[]) => {
    const run = spawnSync('git', args, { encoding: 'utf8' });
    return run.status === 0 ? run.stdout.trim() : '';
  };
  const tracked = (remote: string) => probe('merge-base', head, 'refs/remotes/' + remote + '/main');
  const trackedBase = (() => {
    const preferred = tracked(repairRemote);
    if (preferred) return preferred;
    for (const remote of probe('remote').split('\n')) {
      if (!remote || remote === repairRemote || probe('config', '--get', 'remote.' + remote + '.url') !== repoUrl) continue;
      const base = tracked(remote);
      if (base) return base;
    }
    return '';
  })();
  // A member's slice answers for its own commits. The commit it started from may be newer than the main this host last fetched, and
  // everything between the two would count as the member's change. When main is already at or ahead of the slice, use main so equal
  // and behind heads still resolve to head and skip checks.
  const slice = existsSync(file('code-deliverable')) ? readFileSync(file('code-deliverable'), 'utf8').trim() : '';
  if (/^[a-f0-9]{40}$/.test(slice) && probe('merge-base', slice, head) === slice) {
    return trackedBase && probe('merge-base', slice, trackedBase) === slice ? trackedBase : slice;
  }
  if (trackedBase) return trackedBase;

  const ref = `refs/capsule-hook/main-${process.pid}-${crypto.randomUUID()}`;
  let fetched = false;
  try {
    const fetch = spawnSync('git', ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--', repoUrl, '+refs/heads/main:' + ref], {
      timeout: fetchTimeoutS * 1000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
    fetched = fetch.status === 0;
    const base = fetched && probe('merge-base', head, ref);
    if (base) return base;
  } finally {
    // refuse() exits the process, so release the ref before reporting failure.
    git('update-ref', '-d', ref);
  }
  refuse(head, fetched ? 'Fetched main has no common base with the proposed commit.'
    : 'No usable tracking ref. Fetching main from the configured repository failed.', 'main-base-unresolved');
}

// The hook lives outside the checkout. Load both pregate checks from the checkout it guards.
async function checkPublicExport(base: string, head: string): Promise<void> {
  const root = process.cwd();
  const script = (name: string) => pathToFileURL(join(root, 'scripts', name)).href;
  const files = git('diff', '--name-only', '-z', '--diff-filter=d', base, head).split('\0').filter(Boolean);
  if (!files.length) return;
  const { identifierGate, formatIdentifierHit }: typeof import('../../scripts/public-export-identifier-gate.js') =
    await import(script('public-export-identifier-gate.ts'));
  const identifiers = identifierGate(files, root);
  if (!identifiers.files) return;
  const diagnostics = identifiers.hits.map(formatIdentifierHit);
  if (!identifiers.measured) console.error('PUBLIC-EXPORT private identifiers unchecked: ' + identifiers.note);

  // The marker check remains mandatory even on machines without the private table.
  const { exportLeakCheck }: typeof import('../../scripts/ci-public-export-leak-gate.js') =
    await import(script('ci-public-export-leak-gate.ts'));
  // Redacting a code identifier aborts export before the marker scan. On an already
  // refused head, collect the remaining diagnostics with an empty table. refuse() exits.
  if (diagnostics.length) process.env.ELANOUS_EXPORT_REDACTIONS = devNull;
  const report = exportLeakCheck(files, root);
  for (const hit of report.hits) {
    if (hit.marker !== 'skill-boundary' || files.includes(hit.file)) {
      diagnostics.push(`${hit.file}:${hit.line} ${hit.marker}`);
    }
  }
  if (diagnostics.length) throw new Error(diagnostics.join('\n') + (!report.measured ? '\nPUBLIC-EXPORT check unmeasured: ' + report.detail : ''));
  if (!report.measured) throw Object.assign(new Error('PUBLIC-EXPORT check unmeasured: ' + report.detail), { unmeasured: true });
}

// MAIN-RED-IS-NOT-THE-GOALS (12-23: a rule that another landing had broken on main refused a finished goal, and the goal spent a repair on it).
// The same tests run on the base, and the comparison every gate uses says which failures are main's. True = all of them are.
async function redOnBase(base: string, args: string[], at: string, head: { log: string; junit: string | null }): Promise<boolean> {
  const tree = join(at, 'tree'), files = args.slice(1);
  try {
    const { compareFailures }: typeof import('../kit/gate-desk/failure-compare.js') =
      await import(pathToFileURL(join(process.cwd(), 'src/kit/gate-desk/failure-compare.ts')).href);
    git('-c', 'core.hooksPath=' + devNull, 'worktree', 'add', '--quiet', '--detach', tree, base);
    if (existsSync('node_modules')) symlinkSync(join(process.cwd(), 'node_modules'), join(tree, 'node_modules'));
    const run = testRun(args, join(at, 'base.xml'), base, tree);
    if (run.error || run.signal) return false;
    const { all, preexisting } = compareFailures({ ...head, files }, { ...said(run, join(at, 'base.xml')), files }, true);
    return all.length > 0 && preexisting.length === all.length;
  } catch (error) { console.error('red-on-base: the base could not be measured: ' + String(error).split('\n')[0]); return false; }
  finally { spawnSync('git', ['worktree', 'remove', '--force', tree]); }
}
const testRun = (args: string[], junit: string, base: string, cwd = process.cwd()) => spawnSync('bun', [...args, '--reporter=junit', '--reporter-outfile=' + junit], {
  cwd, encoding: 'utf8', env: { ...process.env, ELANOUS_GATE_BASE_SHA: base }, ...(cwd === process.cwd() ? {} : { timeout: pushTypecheckTimeoutS * 1000 }) });
const said = (run: { stdout: string; stderr: string }, junit: string) => ({ log: [run.stderr, run.stdout].join('\n'), junit: existsSync(junit) ? readFileSync(junit, 'utf8') : null });

// An up-to-date retry can still be followed by PR creation.
if (!updates.trim() && existsSync(file('repair-head'))) heads.add(git('rev-parse', 'HEAD'));
for (const head of heads) {
  try {
    let lost: string | null = null;
    if (existsSync(file('repair-head'))) {
      const target = readFileSync(file('repair-head'), 'utf8').trim();
      try {
        if (!/^[a-f0-9]{40}$/.test(target)) throw Error('invalid repair head');
        const hasPin = existsSync(file('repair-base'));
        const pinned = hasPin ? readFileSync(file('repair-base'), 'utf8').trim() : git('rev-parse', 'refs/remotes/origin/main');
        const ancestry = (ancestor: string, label: string) => {
          const result = spawnSync('git', ['merge-base', '--is-ancestor', ancestor, head], { encoding: 'utf8' });
          if (result.status === 1) throw Error(`${label} is not an ancestor of the proposed head` +
            (label === 'repair target' && /^[a-f0-9]{40}$/.test(pinned)
              ? `. The pinned repair base is (${pinned}). Restore this base to the proposed head's history, for example by merging it into the repair checkout, then commit and retry; keep the repair target in the history too. Restore the repair checkout containing both the repair target and pinned base ${pinned}, or merge that base into the repair before retrying; resolve conflicts without rewriting the repair target.`
              : ''));
          if (result.status !== 0 || result.error) throw Error(`could not check ${label} ancestry (git status ${result.status ?? 'unknown'})`);
          return true;
        };
        const intact = ancestry(target, 'repair target');
        // An explicit launch pin lets us compare against the actual fork even if main moved.
        // Without one, a main outside the repair history cannot establish that comparison.
        if (!hasPin) {
          const check = spawnSync('git', ['merge-base', '--is-ancestor', pinned, head], { encoding: 'utf8' });
          if (check.error || (check.status !== 0 && check.status !== 1))
            throw Error(`could not check pinned repair base ancestry (git status ${check.status ?? 'unknown'})`);
          if (check.status === 1) {
            const launch = git('merge-base', head, pinned);
            const refuseBaseMoved = (base: string) => refuse(head,
              `Current main is outside the repair history and no launch base was pinned (merge-base ${base.slice(0, 12)}); merge or rebase onto main and retry.`,
              'repair-base-moved', false);
            if (intact) refuseBaseMoved(launch);
            throw Error('pinned repair base is not an ancestor of the proposed head');
          }
        }
        // The dispatched main may have moved after the PR forked. Compare to the main the PR actually
        // descends from, not a later commit the repair was never built on. Missing history fails closed.
        const main = git('merge-base', pinned, target);
        if (!/^[a-f0-9]{40}$/.test(main)) throw Error('could not resolve repair base');
        // Pin both ends, including non-HEAD refspecs. Preserve whitespace and newlines in paths.
        // Keep the original pin for the target, but exclude newer main commits already merged into the repair.
        // An unavailable, unrelated or unmerged tracking ref must never replace the pinned comparison.
        // When tracking refs are absent, exclude the pinned main history already in the repair.
        let comparison = git('merge-base', pinned, head);
        for (const ref of [`refs/remotes/${repairRemote}/main`, 'refs/remotes/origin/main']) try {
          const tracked = git('rev-parse', '--verify', ref);
          // The shared ref goes on while the body works, so what counts is how far the repair took main in, not where main is now
          // (12-23: three repairs of 3 to 11 files were refused as 20 to 28 files, main's own).
          const taken = git('merge-base', tracked, head);
          git('merge-base', '--is-ancestor', main, taken);
          comparison = taken;
          break;
        } catch { /* try the next ref or retain the pin */ }
        const paths = (base: string, tip: string) => new Set(gitPaths('diff', '--no-renames', '--name-only', '-z', base + '...' + tip));
        const changed = paths(comparison, head), allowed = paths(main, target);
        // The task asks for one proof scene, and one scene is always four files: pack, expect, scene and scene test, all of one world and
        // one name. The first new pack names them; one new file in each of the four places is the evidence. Anything else, also a file of
        // that name in another folder or a second one in the same place, counts as outside work.
        // New means new to the main this repair was built on. Counted from the older fork point of the PR, a scene that landed in between
        // looks new too, and a change of it would pass as this repair's own proof.
        const builtOn = spawnSync('git', ['merge-base', '--is-ancestor', pinned, head]).status === 0 ? pinned : main;
        const added = gitPaths('diff', '--no-renames', '--name-only', '--diff-filter=A', '-z', builtOn + '...' + head, '--', 'src/ux-sim/')
          .filter(path => path.startsWith('src/ux-sim/') && !allowed.has(path));
        const pack = added.map(path => /^src\/ux-sim\/worlds\/packs\/([^/]+)\/([^/]+)\.yaml$/.exec(path)).find(Boolean);
        const [world, id] = [pack?.[1], pack?.[2]?.toLowerCase()];
        const evidence = new Set(!pack ? [] : [[`src/ux-sim/worlds/packs/${world}/`, '.yaml'], [`src/ux-sim/worlds/expect/${world}/`, '.json'],
          [`src/ux-sim/sim-world/${world}/`, '.ts'], [`src/ux-sim/sim-world/${world}/`, '.sim.test.ts', '.test.ts']]
          .map(([dir, ...ends]) => added.find(path => path.startsWith(dir!) && ends.some(end => path.slice(dir!.length).toLowerCase() === id + end))));
        const outside = [...changed].filter(path => !allowed.has(path) && !evidence.has(path));
        // Name the outside files: a repair body that only sees counts guesses at the rename and burns its budget (FAIL-STRUCT-848375CF862547E30756-1920).
        if (changed.size > fileCap || outside.length > extraFiles)
          throw Error(`files ${changed.size}/${fileCap}, outside target ${outside.length}/${extraFiles}` +
            (outside.length ? ': ' + outside.slice(0, 12).join(', ') + (outside.length > 12 ? `, …+${outside.length - 12} more` : '') : ''));
        if (existsSync(file('pr-tests'))) try {
          const { lostTest } = await import(pathToFileURL(readFileSync(file('pr-tests'), 'utf8')).href) as typeof import('../kit/fleet-conductor/lost-test.js');
          const show = (rev: string, path: string) => { const r = spawnSync('git', ['show', `${rev}:${path}`], { encoding: 'utf8', maxBuffer: 1 << 26 }); return r.status === 0 ? r.stdout : null; };
          const edited = gitPaths('diff', '--no-renames', '--name-only', '-z', target, head).filter(path => changed.has(path) || allowed.has(path));
          // the files of one folder of one commit: a gone test whose twin main holds under another case is not lost (lost-test.ts)
          const names = (rev: string, dir: string) => { const r = spawnSync('git', ['ls-tree', '--name-only', '-z', rev, ...(dir ? ['--', dir + '/'] : [])], { encoding: 'utf8', maxBuffer: 1 << 26 }); if (r.status !== 0) throw Error('the folder could not be listed'); return r.stdout.split('\0').filter(Boolean); };
          lost = lostTest(show, { from: target, head, main: comparison, base: main }, edited, names);
        } catch (error) { console.error('repair-test-lost: could not be read here, HQ asks again before it pushes: ' + String(error).split('\n')[0]); }
      } catch (error) {
        // Keep Git's diagnostic: the command alone cannot distinguish a missing merge base from other failures.
        const stderr = error && typeof error === 'object' && 'stderr' in error ? String(error.stderr ?? '').trim().split(/\r?\n/)[0]?.slice(0, 500) : '';
        const message = `Repair diff refused for ${target} at ${head}: ${String(error).split('\n')[0]}` + (stderr ? `: ${stderr}` : '');
        writeFileSync(file(existsSync(file('mission')) ? 'mission/diff-refused' : 'diff-refused'), message);
        refuse(head, message, 'repair-diff-refused');
      }
    }
    if (lost) refuse(head, `The repair took ${lost}\nPut back what the test asked, word for word, and repair the code instead. HQ does not push a repair that asks less.`, 'repair-test-lost');
    const base = resolveMainBase(head);
    // External projects without the repo gate can still push non-TypeScript changes.
    const manifest = 'release/public-export.yaml';
    // A checkout with the checker can decide the no-diff case without probing the base manifest.
    const hasChecker = existsSync(checker);
    const hasExport = (!hasChecker || base !== head)
      && (existsSync(manifest) || Boolean(git('ls-tree', '--name-only', base, '--', manifest)));
    if (!hasChecker && !hasExport && !git('diff', '--name-only', base, head, '--', '*.ts', '*.tsx', '*.mts', '*.cts')) continue;
    if (git('rev-parse', 'HEAD') !== head || git('status', '--porcelain', '--untracked-files=all')) {
      refuse(head, 'Check out the proposed commit and clean the working tree before pushing.');
    }
    // Head is already on or behind main with a clean tree; ci-typecheck-changed fails closed when base === head.
    if (base === head) continue;
    if (hasExport) {
      try { await checkPublicExport(base, head); }
      catch (error) {
        const unmeasured = !!error && typeof error === 'object' && 'unmeasured' in error && error.unmeasured === true;
        refuse(head, error instanceof Error ? error.message : String(error), unmeasured ? 'pre-push-PUBLIC-EXPORT-unmeasured' : 'pre-push-PUBLIC-EXPORT-red', !unmeasured);
      }
    }
    if (backup.has(head)) continue;
    // The type check reads only this commit against this base, so a commit that passed once is not checked again for another branch.
    // The second push would otherwise wait for a compiler slot. A refused commit is not remembered.
    const verdict = `${base} ${head}`;
    if (existsSync(file('typecheck-passed')) && readFileSync(file('typecheck-passed'), 'utf8').split('\n').includes(verdict)) continue;
    // CHILD-HARNESS-HARVEST-PR: the same host gate protects pushes and ship-to-captain refs.
    const ratchets = 'scripts/ratchets/always-ratchets.test.ts';
    const isolation = 'scripts/ci-isolation-hardcode-gate.ts';
    // BODY-RUNS-THE-REFUSING-RATCHETS: a checkout that has the list of files to run before a push runs that list (the rules contract is
    // one of them), by the program both roads share. The test of the list's own resolver refused nobody and stays with the server's step.
    // At the fleet's push (--ship) nobody is left to mend a red of these files, and a thrown shipment is finished work lost on a server
    // (12 in 48 hours to 12-31): the commit ships, the red is written beside the check for the fleet to name, and the server's step and
    // its repair goal take it from there. A body's own push is refused as before: there the body reads the message.
    const beforePush = 'scripts/ratchets/before-push-check.ts';
    // Who pushes: the fleet (its hand-over check `--ship`, or its own push of a body's commit, which says so in the environment) or the body.
    const byFleet = process.argv.includes('--ship') || process.env.ELANOUS_PUSH_BY_FLEET === '1';
    const shipNamed = (names: string[]) => { writeFileSync(file('ratchets-red'), JSON.stringify({ head, names }) + '\n'); console.error(`ratchets-red: ${head} is shipped with ${names.length} red rules check(s) named.`); };
    let listRan = false;
    if (existsSync(beforePush) && beforePushList > 0) {
      const ran = spawnSync('bun', [beforePush, '--base', base, '--halves', String(beforePushHalves), '--timeout-s', String(beforePushList)], { encoding: 'utf8', env: { ...process.env, ELANOUS_GATE_BASE_SHA: base } });
      const line = [ran.stdout, ran.stderr].join('\n').split(/\r?\n/).reverse().find(l => l.startsWith('BEFORE_PUSH_RATCHETS '));
      let answer: { state?: string; reds?: { test?: string; said?: string }[]; why?: string } | null = null;
      try { answer = line ? JSON.parse(line.slice('BEFORE_PUSH_RATCHETS '.length)) : null; } catch { answer = null; }
      const mark = file('ratchets-red');
      rmSync(mark, { force: true });
      if (answer?.state === 'red' && Array.isArray(answer.reds)) {
        const names = answer.reds.map(r => String(r.test ?? '')).filter(Boolean);
        if (byFleet) shipNamed(names);
        else refuse(head, ['bun ' + beforePush, ...answer.reds.flatMap(r => ['(fail) ' + String(r.test ?? ''), String(r.said ?? '')])].join('\n'), 'harvest-autopsy');
      } else if (answer?.state !== 'green') console.error(`ratchets-not-measured: ${String(answer?.why ?? 'the check gave no answer').slice(0, 200)}`);
      // green, or not measured: neither refuses; the server's step measures every file again
      listRan = answer?.state === 'green' || answer?.state === 'red';
    }
    if (existsSync(ratchets) || existsSync(isolation) || git('ls-tree', '--name-only', base, '--', ratchets, isolation)) {
      const at = mkdtempSync(join(tmpdir(), 'push-base-'));
      process.on('exit', () => rmSync(at, { recursive: true, force: true }));   // refuse() ends the process
      // Without the list, retain both legacy checks when the ratchet file exists; a missing list must not silently skip it.
      for (const args of [...(listRan ? [] : [['test', ...(existsSync(ratchets) ? [ratchets] : []), 'test/rules-contract.test.ts']]), ['run', isolation]]) {
        const junit = join(at, 'head.xml'), tests = args[0] === 'test';
        const checked = tests ? testRun(args, junit, base) : spawnSync('bun', args, { encoding: 'utf8', env: { ...process.env, ELANOUS_GATE_BASE_SHA: base } });
        if (checked.status === 0 && !checked.error) continue;
        if (tests && !checked.error && !checked.signal && await redOnBase(base, args, at, said(checked, junit))) {
          appendFileSync(file('red-on-base'), verdict + '\n');
          console.error(`red-on-base: the push of ${head} goes on, the same tests fail on ${base}.`);
          continue;
        }
        // The list could not be measured here (a slow server, an older checkout) and the rules contract was asked alone: at the fleet's
        // push its red ships named too, by the names of the failing tests. Finished work is not thrown away in exactly the slow case.
        if (byFleet && tests) {
          const failing = [...[checked.stdout, checked.stderr].join('\n').matchAll(/^\(fail\) (.+?)(?: \[[\d.]+m?s\])?\s*$/gm)].map(m => 'test/rules-contract.test.ts > ' + m[1]!);
          shipNamed(failing.length ? failing : ['test/rules-contract.test.ts (red, and its failing test could not be read)']);
          continue;
        }
        refuse(head, [args.join(' '), checked.stderr, checked.stdout, checked.error?.message, checked.signal].filter(Boolean).join('\n'), 'harvest-autopsy');
      }
    }
    // BODY-TYPES-ELSEWHERE: a subagent's commit is checked once, on a check host, so nothing is installed for a check that does not run
    // here. Not measured is not a pass, so it is not remembered as one.
    if (existsSync(file('types-elsewhere'))) { appendFileSync(file('typecheck-unmeasured'), verdict + '\n'); continue; }
    // CAPSULE-SHIP-TYPECHECK-ELSEWHERE: a host without type-check room hands its commit to HQ, and the pregate checks types on a gate
    // host. Only the parent's hand-over check may skip it: a body's own push never passes --ship. The skip is not remembered as a pass.
    if (process.argv.includes('--ship') && process.env.ELANOUS_CAPSULE_TYPECHECK === 'pregate') { incomplete.add(head); continue; }
    // CAPSULE-PUSH-DEPS: the type check refuses a checkout without its types. A body that never needed them did nothing wrong.
    const pwa = git('diff', '--name-only', base, head, '--', 'apps/pwa') ? ['apps/pwa'] : [];
    for (const [dir, marker] of [['.', 'bun-types'], ...pwa.map(dir => [dir, 'next'])] as [string, string][]) {
      if (!existsSync(join(dir, 'bun.lock')) || existsSync(join(dir, 'node_modules', marker))) continue;
      const made = spawnSync('bun', ['install', '--frozen-lockfile'], { cwd: dir, encoding: 'utf8', timeout: installTimeoutS * 1000 });
      if (made.status !== 0) refuse(head, `Installing the dependencies of ${dir} failed: ${made.stderr || made.error?.message || made.signal}`, 'push-deps-install-failed');
    }
    // HQ-SHIPS-WHAT-WAITS-FOR-TYPES (12-23: eleven finished repairs stayed on their servers, because the type check found no memory there and
    // the body stopped the push). Every other check has passed here. The commit is named for HQ until the types have an answer, also when this
    // process is stopped: HQ fetches it, and the pregate checks its types on a gate host.
    const waits = existsSync(file('mission')) ? file('mission/waits-for-types') : null;
    if (waits) { git('update-ref', 'refs/heads/capsule-left/' + head, head); writeFileSync(waits, head); }
    const answered = () => { if (waits) { rmSync(waits, { force: true }); git('update-ref', '-d', 'refs/heads/capsule-left/' + head); } };
    // Its own process group, so a check that is cut leaves no compiler or git behind (msb1 12-23: 14 of them held one core each for an hour).
    const run = spawnSync('bun', ['run', checker, '--local'], {
      encoding: 'utf8', env: { ...process.env, TSC_BASE_REF: base }, detached: true, timeout: pushTypecheckTimeoutS * 1000, killSignal: 'SIGKILL',
    } as Parameters<typeof spawnSync>[2] & { encoding: 'utf8' });
    if ((run.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT') {
      try { process.kill(-run.pid, 'SIGKILL'); } catch { /* the group is gone */ }
      // Not measured is not a pass: it is not remembered, and the pregate and the check after landing measure this head.
      appendFileSync(file('typecheck-unmeasured'), verdict + '\n'); answered();
      console.error(`pre-push-tsc-unmeasured — no answer in ${pushTypecheckTimeoutS}s for ${head}; the push goes on, the pregate measures it.`);
      continue;
    }
    if (run.status === 0 || String(run.stderr).includes('FAIL — 타입 에러가 있다')) answered();   // errors found are the body's work; «not measured» is not
    if (run.status !== 0 || run.error) {
      const output = [run.stderr, run.stdout, run.error?.message, run.signal].filter(Boolean).join('\n');
      const unmeasured = output.includes('tsc-baseline-unmeasured');
      refuse(head, output, unmeasured ? 'pre-push-tsc-unmeasured' : 'pre-push-tsc-red', !unmeasured);
    }
    appendFileSync(file('typecheck-passed'), verdict + '\n');
  } catch (error) { refuse(head, String(error)); }
}
// A backup was not checked, so it is no pass, and an open refusal stays open.
const checked = [...heads].filter(head => !backup.has(head) && !incomplete.has(head));
if (checked.length) appendFileSync(file('passed'), [...checked, ''].join('\n'));
if ([...heads].some(head => !backup.has(head))) rmSync(feedback, { force: true });
