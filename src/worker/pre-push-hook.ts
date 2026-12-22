// Standalone Bun hook copied to the capsule host. Git supplies the proposed object ids on stdin.
// No background worker. The ledger survives agent restarts and the pending feedback is cleared only by green.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { devNull } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';

const file = (name: string) => join(import.meta.dir, name);
const updates = readFileSync(0, 'utf8');
if (process.argv.length > 3 && existsSync(file('previous'))) {
  const prior = spawnSync(file('previous'), process.argv.slice(2), { input: updates, stdio: ['pipe', 'inherit', 'inherit'] });
  if (prior.status !== 0) process.exit(1);
}
const { fileCap, extraFiles, errors, repairs, ratchetGuides, repairRemote, repoUrl, fetchTimeoutS } = JSON.parse(readFileSync(file('settings.json'), 'utf8'));
const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const ledger = existsSync(file('ledger-path')) ? readFileSync(file('ledger-path'), 'utf8') : file('events.jsonl');
const feedback = file('feedback');
const checker = 'scripts/ci-typecheck-changed.ts';
const heads = new Set(updates.trim().split('\n').flatMap(line => {
  const [, sha, ref] = line.split(' ');
  return ref?.startsWith('refs/heads/') && sha && !/^0+$/.test(sha) ? [sha] : [];
}));

function refuse(head: string, output: string, kind = 'pre-push-tsc-red', fixable = true): never {
  // A test run prints a line for every test. Only the failing ones say what to repair: a passing rule must not be named as the cause.
  const lines = output.trim().split(/\r?\n/).filter(line => !line.startsWith('(pass)'));
  const failed = lines.filter(line => /error TS\d+/.test(line) || line.startsWith('(fail)'));
  const thrown = lines.filter(line => /^error: |timed out after \d+/.test(line));
  const diagnostics = [...new Set([...failed, ...thrown])];
  const attempt = existsSync(ledger) ? readFileSync(ledger, 'utf8').trim().split('\n').length + 1 : 1;
  const message = [
    kind + ' — push refused.',
    ...(diagnostics.length ? diagnostics : lines).slice(0, errors),
    ...Object.entries(ratchetGuides).filter(([name]) => lines.join('\n').toUpperCase().includes(name)).map(([name, guide]) => name + ': ' + guide),
    fixable && attempt <= repairs ? 'Fix these errors, commit and retry the push.' : 'Repair budget spent. Hand off the diagnostics.',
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
  // A member's slice answers for its own commits. The commit it started from may be newer than the main this host last fetched, and
  // everything between the two would count as the member's change.
  const slice = existsSync(file('code-deliverable')) ? readFileSync(file('code-deliverable'), 'utf8').trim() : '';
  if (/^[a-f0-9]{40}$/.test(slice) && probe('merge-base', slice, head) === slice) return slice;
  const preferred = tracked(repairRemote);
  if (preferred) return preferred;
  for (const remote of probe('remote').split('\n')) {
    if (!remote || remote === repairRemote || probe('config', '--get', 'remote.' + remote + '.url') !== repoUrl) continue;
    const base = tracked(remote);
    if (base) return base;
  }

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
  if (!report.measured) diagnostics.push('PUBLIC-EXPORT check failed: ' + report.detail);
  for (const hit of report.hits) {
    if (hit.marker !== 'skill-boundary' || files.includes(hit.file)) {
      diagnostics.push(`${hit.file}:${hit.line} ${hit.marker}`);
    }
  }
  if (diagnostics.length) throw new Error(diagnostics.join('\n'));
}

// An up-to-date retry can still be followed by PR creation.
if (!updates.trim() && existsSync(file('repair-head'))) heads.add(git('rev-parse', 'HEAD'));
for (const head of heads) {
  try {
    if (existsSync(file('repair-head'))) {
      const target = readFileSync(file('repair-head'), 'utf8').trim();
      try {
        if (!/^[a-f0-9]{40}$/.test(target)) throw Error('invalid repair head');
        const main = existsSync(file('repair-base')) ? readFileSync(file('repair-base'), 'utf8').trim() : git('rev-parse', 'refs/remotes/origin/main');
        git('merge-base', '--is-ancestor', main, head);
        git('merge-base', '--is-ancestor', target, head);
        // Pin both ends, including non-HEAD refspecs. Preserve whitespace and newlines in paths.
        git('diff', '--stat', main + '...' + head);
        const paths = (tip: string) => new Set(execFileSync('git',
          ['diff', '--no-renames', '--name-only', '-z', main + '...' + tip], { encoding: 'utf8' }).split('\0').filter(Boolean));
        const changed = paths(head), allowed = paths(target);
        // The task asks for one proof scene, and one scene is always four files: pack, expect, scene and scene test, all of one world and
        // one name. The first new pack names them; one new file in each of the four places is the evidence. Anything else, also a file of
        // that name in another folder or a second one in the same place, counts as outside work.
        const added = execFileSync('git', ['diff', '--no-renames', '--name-only', '--diff-filter=A', '-z', main + '...' + head], { encoding: 'utf8' })
          .split('\0').filter(path => path.startsWith('src/ux-sim/') && !allowed.has(path));
        const pack = added.map(path => /^src\/ux-sim\/worlds\/packs\/([^/]+)\/([^/]+)\.yaml$/.exec(path)).find(Boolean);
        const [world, id] = [pack?.[1], pack?.[2]?.toLowerCase()];
        const evidence = new Set(!pack ? [] : [[`src/ux-sim/worlds/packs/${world}/`, '.yaml'], [`src/ux-sim/worlds/expect/${world}/`, '.json'],
          [`src/ux-sim/sim-world/${world}/`, '.ts'], [`src/ux-sim/sim-world/${world}/`, '.sim.test.ts', '.test.ts']]
          .map(([dir, ...ends]) => added.find(path => path.startsWith(dir!) && ends.some(end => path.slice(dir!.length).toLowerCase() === id + end))));
        const extra = [...changed].filter(path => !allowed.has(path) && !evidence.has(path)).length;
        if (changed.size > fileCap || extra > extraFiles) throw Error(`files ${changed.size}/${fileCap}, outside target ${extra}/${extraFiles}`);
      } catch (error) {
        const message = `Repair diff refused for ${target} at ${head}: ${String(error).split('\n')[0]}`;
        writeFileSync(file(existsSync(file('mission')) ? 'mission/diff-refused' : 'diff-refused'), message);
        refuse(head, message, 'repair-diff-refused');
      }
    }
    const base = resolveMainBase(head);
    // External projects without the repo gate can still push non-TypeScript changes.
    const manifest = 'release/public-export.yaml';
    const hasExport = existsSync(manifest) || Boolean(git('ls-tree', '--name-only', base, '--', manifest));
    if (!hasExport && !existsSync(checker) && !git('diff', '--name-only', base, head, '--', '*.ts', '*.tsx', '*.mts', '*.cts')) continue;
    if (git('rev-parse', 'HEAD') !== head || git('status', '--porcelain', '--untracked-files=all')) {
      refuse(head, 'Check out the proposed commit and clean the working tree before pushing.');
    }
    // Head is already on or behind main with a clean tree; ci-typecheck-changed fails closed when base === head.
    if (base === head) continue;
    if (hasExport) {
      try { await checkPublicExport(base, head); }
      catch (error) { refuse(head, error instanceof Error ? error.message : String(error), 'pre-push-PUBLIC-EXPORT-red'); }
    }
    // The type check reads only this commit against this base, so a commit that passed once is not checked again for another branch.
    // The second push would otherwise wait for a compiler slot. A refused commit is not remembered.
    const verdict = `${base} ${head}`;
    if (existsSync(file('typecheck-passed')) && readFileSync(file('typecheck-passed'), 'utf8').split('\n').includes(verdict)) continue;
    // CHILD-HARNESS-HARVEST-PR: the same host gate protects pushes and ship-to-captain refs.
    const ratchets = 'scripts/ratchets/always-ratchets.test.ts';
    const isolation = 'scripts/ci-isolation-hardcode-gate.ts';
    if (existsSync(ratchets) || existsSync(isolation) || git('ls-tree', '--name-only', base, '--', ratchets, isolation)) {
      for (const args of [['test', ratchets, 'test/rules-contract.test.ts'], ['run', isolation]]) {
        const checked = spawnSync('bun', args, {
          encoding: 'utf8', env: { ...process.env, ELANOUS_GATE_BASE_SHA: base },
        });
        if (checked.status !== 0 || checked.error) refuse(head,
          [args.join(' '), checked.stderr, checked.stdout, checked.error?.message, checked.signal].filter(Boolean).join('\n'),
          'harvest-autopsy');
      }
    }
    // CAPSULE-SHIP-TYPECHECK-ELSEWHERE: a host without type-check room hands its commit to HQ, and the pregate checks types on a gate
    // host. Only the parent's hand-over check may skip it: a body's own push never passes --ship. The skip is not remembered as a pass.
    if (process.argv.includes('--ship') && process.env.ELANOUS_CAPSULE_TYPECHECK === 'pregate') continue;
    const run = spawnSync('bun', ['run', checker, '--local'], {
      encoding: 'utf8', env: { ...process.env, TSC_BASE_REF: base },
    });
    if (run.status !== 0 || run.error) refuse(head, [run.stderr, run.stdout, run.error?.message, run.signal].filter(Boolean).join('\n'));
    appendFileSync(file('typecheck-passed'), verdict + '\n');
  } catch (error) { refuse(head, String(error)); }
}
if (heads.size) {
  appendFileSync(file('passed'), [...heads, ''].join('\n'));
  rmSync(feedback, { force: true });
}
