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

function refuse(head: string, output: string, kind = 'pre-push-tsc-red'): never {
  const lines = output.trim().split(/\r?\n/);
  const diagnostics = lines.filter(line => /error TS\d+/.test(line));
  const attempt = existsSync(ledger) ? readFileSync(ledger, 'utf8').trim().split('\n').length + 1 : 1;
  const message = [
    kind + ' — push refused.',
    ...(diagnostics.length ? diagnostics : lines).slice(0, errors),
    ...Object.entries(ratchetGuides).filter(([name]) => output.toUpperCase().includes(name)).map(([name, guide]) => name + ': ' + guide),
    attempt <= repairs ? 'Fix these errors, commit and retry the push.' : 'Repair budget spent. Hand off the diagnostics.',
  ].join('\n');
  mkdirSync(dirname(ledger), { recursive: true });
  appendFileSync(ledger, JSON.stringify({ kind, at: new Date(), head, attempt, message }) + '\n');
  const pending = feedback + '.' + process.pid;
  writeFileSync(pending, JSON.stringify({ message, retry: attempt <= repairs, checkout: process.cwd() }));
  renameSync(pending, feedback);
  console.error(message);
  process.exit(1);
}

// Pin the common ancestor for both checks. Linked worktrees share the ref namespace.
function resolveMainBase(head: string): string {
  const probe = (...args: string[]) => {
    const run = spawnSync('git', args, { encoding: 'utf8' });
    return run.status === 0 ? run.stdout.trim() : '';
  };
  const tracked = (remote: string) => probe('merge-base', head, 'refs/remotes/' + remote + '/main');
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
        const main = git('rev-parse', 'refs/remotes/origin/main');
        git('merge-base', '--is-ancestor', main, head);
        git('merge-base', '--is-ancestor', target, head);
        // Pin both ends, including non-HEAD refspecs. Preserve whitespace and newlines in paths.
        git('diff', '--stat', main + '...' + head);
        const paths = (tip: string) => new Set(execFileSync('git',
          ['diff', '--no-renames', '--name-only', '-z', main + '...' + tip], { encoding: 'utf8' }).split('\0').filter(Boolean));
        const changed = paths(head), allowed = paths(target);
        const extra = [...changed].filter(path => !allowed.has(path)).length;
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
    const run = spawnSync('bun', ['run', checker, '--local'], {
      encoding: 'utf8', env: { ...process.env, TSC_BASE_REF: base },
    });
    if (run.status !== 0 || run.error) refuse(head, [run.stderr, run.stdout, run.error?.message, run.signal].filter(Boolean).join('\n'));
  } catch (error) { refuse(head, String(error)); }
}
if (heads.size) rmSync(feedback, { force: true });
