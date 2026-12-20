// Standalone Bun hook copied to the capsule host. Git supplies the proposed object ids on stdin.
// No background worker. The ledger survives agent restarts and the pending feedback is cleared only by green.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';

const file = (name: string) => join(import.meta.dir, name);
const updates = readFileSync(0, 'utf8');
if (process.argv.length > 3 && existsSync(file('previous'))) {
  const prior = spawnSync(file('previous'), process.argv.slice(2), { input: updates, stdio: ['pipe', 'inherit', 'inherit'] });
  if (prior.status !== 0) process.exit(1);
}
const { errors, repairs, ratchetGuides, repairRemote, repoUrl, fetchTimeoutS } = JSON.parse(readFileSync(file('settings.json'), 'utf8'));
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
  if (identifiers.hits.length) throw new Error(identifiers.hits.map(formatIdentifierHit).join('\n'));
  if (!identifiers.measured) console.error('PUBLIC-EXPORT private identifiers unchecked: ' + identifiers.note);

  // The marker check remains mandatory even on machines without the private table.
  const { exportLeakCheck }: typeof import('../../scripts/ci-public-export-leak-gate.js') =
    await import(script('ci-public-export-leak-gate.ts'));
  const report = exportLeakCheck(files, root);
  if (!report.measured) throw new Error('PUBLIC-EXPORT check failed: ' + report.detail);
  const hits = report.hits.filter(hit => hit.marker !== 'skill-boundary' || files.includes(hit.file));
  if (hits.length) throw new Error(hits.map(hit => `${hit.file}:${hit.line} ${hit.marker}`).join('\n'));
}

for (const head of heads) {
  try {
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
