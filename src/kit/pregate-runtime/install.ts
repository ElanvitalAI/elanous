import { randomUUID } from 'node:crypto';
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

/** Called under the rail lock. Never adopt an unknown hand copy as a trusted version. */
export function preparePregate(repo: string, runtimeDir: string, sha: string) {
  const path = join(runtimeDir, file);
  const version = path + '.revision';
  const old = read(path);
  const previous = read(version)?.toString().trim();
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('Invalid pregate revision');
  const target = gitMainReader(repo, sha)(file);
  if (!target?.length) throw new Error('Missing or empty pinned pregate');
  if (previous !== undefined) {
    const report = inspectPregate(repo, runtimeDir, previous);
    if (!report.ok) throw new Error(report.line);
  } else if (old && !target.equals(old)) {
    throw new Error('Unverified pregate runtime drift. Compare the HQ source before migration.');
  }
  return () => {
    mkdirSync(runtimeDir, { recursive: true });
    const current = read(path);
    if ((old ? !current?.equals(old) : current !== null) || read(version)?.toString().trim() !== previous)
      throw new Error('Pregate runtime drift during rail install');
    if (old && !target.equals(old)) replace(path + '.rollback.' + previous, old, 0o700);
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

export async function hqPregateTarget(host: string, pinRepo?: string): Promise<PregateTarget | undefined> {
  const { hqHosts } = await import('../resource-facts/index.js');
  if (!hqHosts().includes(host)) return;
  const { liveHostPaths } = await import('../host-paths/live.js');
  const root = liveHostPaths().roots.hqRoot;
  const { openMsgStore } = await import('../../msg/msg-store.js');
  return {
    repo: pinRepo ?? join(root, 'repo.git'),
    runtimeDir: join(root, RUNTIME_TOOLS_REPO_DIR),
    notify: pregateInbox(openMsgStore),
  };
}
