import { win32 } from 'node:path';
import { copyFileSync, mkdirSync, symlinkSync, constants } from 'node:fs';
import type { WorkspaceGcPort } from './capsule-workspace-gc.js';

/** CAPSULE-COW-OVERLAY-PATCH seam: canonical keys for the virtual layer/plumbing index. */
export class WindowsWorkspaceView {
  readonly root: string;
  constructor(root: string) { this.root = windowsPath(root); }
  key(path: string): string {
    const full = windowsPath(path);
    const rel = win32.relative(this.root, full);
    if (!rel || rel.startsWith('..') || win32.isAbsolute(rel)) throw Error('workspace-path-outside');
    return rel.replaceAll('\\', '/').toLowerCase();
  }
}
export function windowsPath(path: string): string {
  if (!/^[a-z]:[\\/]/i.test(path) || /[\x00-\x1f<>"|?*]/.test(path) || path.slice(2).includes(':')) throw Error('windows-path-refused');
  if (path.slice(3).split(/[\\/]/).some(p => /[. ]$/.test(p) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p))) throw Error('windows-path-refused');
  return win32.normalize(path).toLowerCase();
}
export interface WindowsVolume { id: string; filesystem: string; flags: number; longPaths: boolean; projfs: boolean }
export type WindowsPromotion = 'block-clone' | 'hardlink' | 'copy';
/** Dedicated runtime supplies this shared exec door; never spawn PowerShell for individual operations.
 * volume/clone/link/unlink/job are implemented by Elanous.Win.Verify.CapsuleWorkspace.
 * Host enumerates sealed snapshot files, creates parents, and uses fs.symlink(..., 'junction') for deps.
 * exclusive and reserveCopy must share the snapshot pool/GC lock and disk reservation ledger.
 */
export interface WindowsWorkspacePort {
  exclusive<T>(fn: () => T): T;
  volume(path: string): WindowsVolume;
  reserveCopy(bytes: number): boolean;
  exec(op: 'block-clone' | 'hardlink' | 'copy' | 'junction' | 'terminate-job', source: string, target: string): void;
  row(kind: string, path: string, detail: string): void;
}
export function promoteWindowsWorkspace(port: WindowsWorkspacePort, input: {
  source: string; target: string; files: { path: string; bytes: number }[]; deps: { source: string; path: string }[];
}): { mode: WindowsPromotion | 'virtual'; reason?: string } {
  return port.exclusive(() => {
    try {
      const source = windowsPath(input.source), target = windowsPath(input.target);
      if (source === target || source.startsWith(target + '\\') || target.startsWith(source + '\\')) throw Error('workspace-overlap');
      const view = new WindowsWorkspaceView(target), keys = new Set<string>();
      const paths = input.files.map(f => ({ source: win32.join(source, f.path), target: win32.join(target, f.path), bytes: f.bytes }));
      const deps = input.deps.map(d => ({ source: windowsPath(d.source), target: win32.join(target, d.path) }));
      const from = port.volume(source), to = port.volume(target);
      for (const p of [...paths, ...deps]) {
        windowsPath(p.source); const key = view.key(p.target);
        if (keys.has(key) || [...keys].some(k => k.startsWith(key + '/') || key.startsWith(k + '/'))) throw Error('workspace-path-collision');
        keys.add(key);
      }
      // Validate the entire plan before the first filesystem write (MAX_PATH includes the NUL).
      for (const p of [source, target, ...paths.flatMap(p => [p.source, p.target]), ...deps.flatMap(p => [p.source, p.target])]) {
        if (!port.volume(p).longPaths && p.length >= 260) throw Error('windows-long-path');
      }
      let bytes = 0;
      for (const f of paths) { if (!Number.isSafeInteger(f.bytes) || f.bytes < 0) throw Error('invalid-copy-size'); bytes += f.bytes; }
      if (!Number.isSafeInteger(bytes)) throw Error('invalid-copy-size');
      const mode: WindowsPromotion = from.id === to.id && to.filesystem.toUpperCase() === 'REFS' && (to.flags & 0x08000000) !== 0 ? 'block-clone' :
        from.id === to.id && to.filesystem.toUpperCase() === 'NTFS' && (to.flags & 0x00400000) !== 0 ? 'hardlink' : 'copy';
      if (mode === 'copy' && !port.reserveCopy(bytes)) throw Error('copy-disk-budget');
      port.row('capability', target, JSON.stringify({ filesystem: to.filesystem, flags: to.flags, projfs: to.projfs, mode }));
      for (const f of paths) port.exec(mode, f.source, f.target);
      for (const d of deps) port.exec('junction', d.source, d.target);
      port.row('promoted', target, mode);
      return { mode };
    } catch (e) {
      // No silent unbudgeted copy after a clone failure. The pool retains partial output for GC.
      const reason = String(e); port.row('promotion-refused', input.target, reason);
      return { mode: 'virtual', reason };
    }
  });
}
/** Wrap the durable store: a failed deletion stays a row and is retried by the next existing GC tick. */
export function windowsWorkspaceGc(port: WorkspaceGcPort, native: WindowsWorkspacePort): WorkspaceGcPort {
  return { ...port, salvage: row => {
    native.exec('terminate-job', row.path, ''); // Must fail closed if job ownership cannot be established.
    port.salvage(row);
  }, remove: row => {
    try { port.remove(row); }
    catch (e) { row.tombstone = true; port.put({ ...row }); native.row('tombstone', row.path, String(e)); throw e; }
  } };
}
export function windowsWorkspaceDoctor(port: WindowsWorkspacePort, root: string): void {
  const path = windowsPath(root), v = port.volume(path);
  port.row('doctor-proposal', path, 'Consider a Defender performance/exclusion review for this capsule-ws root; no settings changed.');
  port.row('projfs-detected', path, String(v.projfs)); // Detection only; no feature enable operation exists.
}

/** Bind the dedicated runtime's shared native-call function; no shell or PowerShell dependency.
 * Call only from promoteWindowsWorkspace, after the pool has reserved the copy budget.
 * Runtime maps terminate-job to its retained Children object for the workspace.
 */
export function windowsWorkspaceExec(sharedExec: (method: string, args: string[]) => void): WindowsWorkspacePort['exec'] {
  return (op, source, target) => {
    if (op === 'terminate-job') { sharedExec('CapsuleWorkspace.Children.Terminate', [source]); return; }
    mkdirSync(win32.dirname(target), { recursive: true });
    if (op === 'junction') symlinkSync(source, target, 'junction');
    else if (op === 'copy') copyFileSync(source, target, constants.COPYFILE_EXCL);
    else sharedExec('CapsuleWorkspace.' + (op === 'block-clone' ? 'BlockClone' : 'ReadOnlyLink'), [source, target]);
  };
}
