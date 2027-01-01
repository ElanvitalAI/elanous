import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitMainReader, pregateRuntimeDrift, RUNTIME_TOOLS_REPO_DIR } from './drift.js';

const file = 'pregate.py';

function replace(path: string, data: Buffer | string, mode: number) {
  const temp = path + '.' + randomUUID();
  try {
    writeFileSync(temp, data, { flag: 'wx', mode });
    renameSync(temp, path);
  } finally { rmSync(temp, { force: true }); }
}

function read(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile()) throw new Error('Expected a regular file at ' + path);
  return readFileSync(path);
}

export function inspectPregate(repo: string, runtimeDir: string, sha: string) {
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('Invalid pregate revision');
  return pregateRuntimeDrift({ runtimeDir, files: [file], readMain: gitMainReader(repo, sha) });
}

/** Headquarters still runs a copy put there by hand: no rail has taken it over yet. */
export class PregateByHand extends Error {}

/** Called under the rail lock. Never adopt an unknown hand copy as a trusted version. A copy that was taken over and edited by hand since
 *  stops no rail: the edited file is kept beside the new one, and `warn` says where. */
export function preparePregate(repo: string, runtimeDir: string, sha: string, warn: (message: string) => void = () => {}) {
  const path = join(runtimeDir, file);
  const version = path + '.revision';
  const old = read(path);
  const previous = read(version)?.toString().trim();
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('Invalid pregate revision');
  const target = gitMainReader(repo, sha)(file);
  if (!target?.length) throw new Error('Missing or empty pinned pregate');
  let edited: string | undefined;
  if (previous !== undefined) {
    const report = inspectPregate(repo, runtimeDir, previous);
    if (!report.ok && old && !target.equals(old)) edited = report.line;
  } else if (old && !target.equals(old)) {
    throw new PregateByHand('Unverified pregate runtime drift. Compare the HQ source before migration.');
  }
  return () => {
    mkdirSync(runtimeDir, { recursive: true });
    const current = read(path);
    if ((old ? !current?.equals(old) : current !== null) || read(version)?.toString().trim() !== previous)
      throw new Error('Pregate runtime drift during rail install');
    if (old && !target.equals(old)) {
      const kept = path + (edited ? '.edited.' + createHash('sha256').update(old).digest('hex').slice(0, 12) : '.rollback.' + previous);
      replace(kept, old, 0o700);
      if (edited) warn('Pregate at headquarters was edited by hand (' + edited + '). This rail put ' + sha.slice(0, 12) + ' in its place and kept the edited file: ' + kept);
    }
    replace(path, target, 0o755);
    try {
      const report = inspectPregate(repo, runtimeDir, sha);
      if (!report.ok) throw new Error(report.line);
      replace(version, sha + '\n', 0o644);
    } catch (error) {
      if (old) replace(path, old, 0o755);
      else rmSync(path, { force: true });
      throw error;
    }
  };
}

export interface PregateTarget {
  repo: string;
  runtimeDir: string;
  notify: (message: string) => void;
}

export function pregateInbox(open: typeof import('../../msg/msg-store.js').openMsgStore, path?: string) {
  return (body: string) => {
    const store = open(path);
    try { store.post({ from: 'rail-watch', to: 'OP', kind: 'info', body }); }
    finally { store.close(); }
  };
}

/** The pregate copy of headquarters when this machine (or the named host) is headquarters. The ledger's name for headquarters may be
 *  the machine's own name (`hq` door) and not what its system calls itself. */
export async function hqPregateTarget(host?: string, pinRepo?: string): Promise<PregateTarget | undefined> {
  const { hqHosts } = await import('../resource-facts/index.js');
  const names = host ? [host] : [(await import('../stage-ledger/rail-live.js')).liveHost()];
  if (!host) try { names.push((await import('../../hq/hq.js')).hqLocalHostName()); } catch { /* an unreadable name file is no reason to stop a rail */ }
  if (!hqHosts().some(hq => names.includes(hq))) return;
  const { liveHostPaths } = await import('../host-paths/live.js');
  const root = liveHostPaths().roots.hqRoot;
  const { openMsgStore } = await import('../../msg/msg-store.js');
  return {
    repo: pinRepo ?? join(root, 'repo.git'),
    runtimeDir: join(root, RUNTIME_TOOLS_REPO_DIR),
    notify: pregateInbox(openMsgStore),
  };
}
