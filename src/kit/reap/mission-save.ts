// Save a quiet linked mission checkout without changing its branch or its real index.
// This deliberately does not authorize removal: the end-cause ledger still has to be written first.
import { createHash } from 'node:crypto';
import { lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { tryAdvisoryFileLock } from '../../storage/advisory-file-lock.js';
import type { HandWtAgeDeps } from './hand-wt-age.js';
import type { AskOrigin } from './origin-saved.js';

/** Conservatively refuse credentials, ignored files, links and repositories inside the checkout.
 * An unreadable entry is not an empty entry. Never print a filename's contents. */
function inspect(tree: string, maxBytes: number): string | null {
  let bytes = 0;
  const walk = (dir: string): string | null => {
    for (const name of readdirSync(dir)) {
      if (dir === tree && name === '.git') continue;
      if (/^(?:\.git|\.ssh|\.aws|\.gnupg|\.codex|\.claude|\.env(?:\..*)?|\.cell-env.*|credentials(?:\..*)?|auth\.json|id_(?:rsa|dsa|ecdsa|ed25519)(?:\..*)?)$/iu.test(name)
        || /\.(?:pem|key|p12|pfx|secret|token)$/iu.test(name)) return 'mission-login-or-key';
      const path = join(dir, name), st = lstatSync(path);
      if (st.isSymbolicLink() || (!st.isFile() && !st.isDirectory())) return 'mission-unsupported-file';
      if (st.isDirectory()) { const why = walk(path); if (why) return why; continue; }
      bytes += st.size;
      if (bytes > maxBytes) return 'mission-save-too-large';
      const contents = readFileSync(path);
      if (/-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY(?: BLOCK)?-----/u.test(contents.toString('latin1'))) return 'mission-login-or-key';
    }
    return null;
  };
  try { return walk(tree); } catch { return 'mission-save-unreadable'; }
}

export function saveMissionWork(tree: string, deps: HandWtAgeDeps, ask: AskOrigin, maxBytes: number, timeoutMs: number): string {
  const git = (args: readonly string[], env?: Readonly<Record<string, string>>) => deps.git(args, tree, timeoutMs, env);
  const head = git(['rev-parse', '--verify', 'HEAD^{commit}']);
  const sha = head.stdout.trim();
  if (head.status !== 0 || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(sha)) return 'mission-save-unreadable';
  // Until all local refs can be saved, do not lose unpublished history or a clone's other refs.
  if (!lstatSync(join(tree, '.git')).isFile()) return 'mission-save-clone-unsupported';
  if (ask(tree, [sha]) !== 'saved') return 'mission-base-unconfirmed';
  const common = git(['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (common.status || !common.stdout.trim()) return 'mission-save-unreadable';
  const lockName = createHash('sha256').update(tree).digest('hex');
  let unlock: ReturnType<typeof tryAdvisoryFileLock>;
  try { unlock = tryAdvisoryFileLock(join(common.stdout.trim(), 'elanous-mission-save', `${lockName}.lock`)); }
  catch { return 'mission-save-unreadable'; }
  if (!unlock) return 'mission-save-busy';
  let temp: string | undefined;
  try {
    const why = inspect(tree, maxBytes); if (why) return why;
    const ignored = git(['--no-optional-locks', 'ls-files', '--others', '--ignored', '--exclude-standard', '-z']);
    if (ignored.status || ignored.stdout) return ignored.status ? 'mission-save-unreadable' : 'mission-ignored-files';
    // A single snapshot cannot preserve a separately staged version of a file.
    if (git(['diff', '--cached', '--quiet', '--no-ext-diff']).status !== 0) return 'mission-staged-work';
    const gitDir = git(['rev-parse', '--absolute-git-dir']);
    if (gitDir.status || !gitDir.stdout.trim()) return 'mission-save-unreadable';
    for (const name of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer']) {
      try { if (lstatSync(join(gitDir.stdout.trim(), name), { throwIfNoEntry: false })) return 'mission-incomplete-operation'; }
      catch { return 'mission-save-unreadable'; }
    }
    const date = git(['show', '-s', '--format=%cI', sha]);
    if (date.status || !date.stdout.trim()) return 'mission-save-unreadable';
    temp = mkdtempSync(join(tmpdir(), 'elanous-mission-save-'));
    const index = join(temp, 'index');
    const env = { GIT_INDEX_FILE: index, GIT_AUTHOR_NAME: 'Elanous salvage', GIT_AUTHOR_EMAIL: 'salvage@elanous.local',
      GIT_COMMITTER_NAME: 'Elanous salvage', GIT_COMMITTER_EMAIL: 'salvage@elanous.local',
      GIT_AUTHOR_DATE: date.stdout.trim(), GIT_COMMITTER_DATE: date.stdout.trim() };
    const snapshot = (): string | null => {
      if (git(['read-tree', sha], env).status || git(['add', '-A', '--', '.'], env).status) return null;
      const result = git(['write-tree'], env), value = result.stdout.trim();
      return result.status === 0 && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(value) ? value : null;
    };
    const savedTree = snapshot(); if (!savedTree) return 'mission-save-unreadable';
    // Inspect the actual git objects as well: the working files can change while git reads them,
    // and clean filters may produce different content from the files inspected above.
    const objects = git(['ls-tree', '-rz', '--full-tree', savedTree]);
    if (objects.status) return 'mission-save-unreadable';
    for (const row of objects.stdout.split('\0').filter(Boolean)) {
      const match = /^(100644|100755) blob ([0-9a-f]{40}|[0-9a-f]{64})\t([\s\S]+)$/u.exec(row);
      if (!match) return 'mission-unsupported-file';
      if (match[3]!.split('/').some(name => /^(?:\.git|\.ssh|\.aws|\.gnupg|\.codex|\.claude|\.env(?:\..*)?|\.cell-env.*|credentials(?:\..*)?|auth\.json|id_(?:rsa|dsa|ecdsa|ed25519)(?:\..*)?)$/iu.test(name) || /\.(?:pem|key|p12|pfx|secret|token)$/iu.test(name))) return 'mission-login-or-key';
      const blob = git(['cat-file', 'blob', match[2]!]);
      if (blob.status) return 'mission-save-unreadable';
      if (/-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY(?: BLOCK)?-----/u.test(blob.stdout)) return 'mission-login-or-key';
    }
    const commit = git(['commit-tree', savedTree, '-p', sha, '-m', 'Save ended mission work'], env);
    const saved = commit.stdout.trim();
    if (commit.status || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(saved)) return 'mission-save-unreadable';
    // Never overwrite another saved ref; deterministic commit makes a retry idempotent.
    const ref = `refs/elanous-resume/ended-body/${saved}`;
    if (git(['push', 'origin', `${saved}:${ref}`]).status) return 'mission-save-push-failed';
    const check = git(['ls-remote', '--refs', 'origin', ref]);
    if (check.status || check.stdout.trim() !== `${saved}\t${ref}`) return 'mission-save-unconfirmed';
    if (inspect(tree, maxBytes) || snapshot() !== savedTree || git(['rev-parse', '--verify', 'HEAD^{commit}']).stdout.trim() !== sha) return 'mission-save-changed';
    return 'mission-saved-awaiting-ledger';
  } catch { return 'mission-save-unreadable'; }
  finally { if (temp) rmSync(temp, { recursive: true, force: true }); unlock(); }
}
