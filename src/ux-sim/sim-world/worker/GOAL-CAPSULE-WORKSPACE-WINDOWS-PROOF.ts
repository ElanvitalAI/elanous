import assert from 'node:assert/strict';
import { promoteWindowsWorkspace, windowsWorkspaceGc, windowsWorkspaceDoctor, WindowsWorkspaceView, windowsPath, type WindowsWorkspacePort } from '../../../worker/capsule-workspace-windows.js';
import { sweepWorkspaceGc, type WorkspaceGcPort, type WorkspaceRow } from '../../../worker/capsule-workspace-gc.js';
import type { SimWorldScenario } from '../types.js';
const source = 'c:\\snap', target = 'c:\\capsule-ws\\one';
const plan = { source, target, files: [{ path: 'src\\a.ts', bytes: 4096 }], deps: [{ source: 'C:\\deps', path: 'node_modules' }] };
function world(fs = 'ReFS', projfs = false) {
  const files = new Map([[source + '\\src\\a.ts', { text: 'snapshot', readonly: true }]]);
  const events: string[] = []; let disk = 0, time = 0, reserved = 0;
  const port: WindowsWorkspacePort = {
    exclusive: fn => fn(), volume: () => ({ id: 'synthetic-volume', filesystem: fs, flags: 0x08400000, longPaths: false, projfs }),
    reserveCopy: bytes => { reserved += bytes; return bytes <= 1024; },
    exec: (op, from, to) => {
      events.push(op);
      if (op === 'junction' || op === 'terminate-job') return;
      const inode = files.get(from); assert(inode);
      if (op === 'hardlink') files.set(to, inode);
      else files.set(to, { ...inode, readonly: false });
      disk += op === 'copy' ? 4096 : 0; time += op === 'copy' ? 400 : 1;
    },
    row: (kind, _path, detail) => events.push(kind + ':' + detail),
  };
  return { port, files, events, costs: () => ({ disk, time, reserved }) };
}
async function promotion() {
  for (const fs of ['ReFS', 'NTFS']) {
    const w = world(fs);
    w.port.reserveCopy = () => true; // Let the always-copy mutant run, then measure its cost.
    const result = promoteWindowsWorkspace(w.port, plan);
    assert(w.costs().disk <= 1024, 'promotion disk budget exceeded'); assert(w.costs().time <= 10, 'promotion time budget exceeded');
    assert.equal(result.mode, fs === 'ReFS' ? 'block-clone' : 'hardlink');
    assert(w.events.includes('junction'));
    assert.equal(w.costs().reserved, 0);
    const key = target + '\\src\\a.ts', inode = w.files.get(key)!;
    if (fs === 'NTFS') {
      const write = () => { if (inode.readonly) throw Error('readonly'); inode.text = 'damaged'; };
      assert.throws(write, /readonly/);
      // Model the native ReplaceLink operation: unlink one directory entry; rename private staged inode.
      w.files.delete(key); w.files.set(key, { text: 'changed', readonly: false });
    } else inode.text = 'changed';
    assert.equal(w.files.get(source + '\\src\\a.ts')!.text, 'snapshot');
    assert.equal(w.files.get(source + '\\src\\a.ts')!.readonly, true);
  }
  const view = new WindowsWorkspaceView(target);
  assert.equal(view.key('c:\\CAPSULE-WS\\ONE\\Src\\A.ts'), 'src/a.ts');
  for (const path of ['\\\\server\\share', '\\\\?\\C:\\snap', 'C:relative', 'C:\\snap\\aux', 'C:\\snap\\x:stream']) assert.throws(() => windowsPath(path));
}
async function longPath() {
  const w = world();
  w.files.set(source + '\\' + 'x'.repeat(250), { text: 'long file', readonly: true });
  const result = promoteWindowsWorkspace(w.port, { ...plan, files: [{ path: 'x'.repeat(250), bytes: 1 }] });
  assert.equal(result.mode, 'virtual'); assert.match(result.reason!, /windows-long-path/);
  assert.equal(w.files.size, 2); assert(w.events.some(e => e.startsWith('promotion-refused:')));
  assert.equal(w.costs().reserved, 0);
}
async function lockedFile() {
  const w = world(), rows: WorkspaceRow[] = [{ path: target, kind: 'capsule-ws', state: 'dead', ownerAlive: false, changedAt: 0, bytes: 4096, upperBytes: 0, mounts: [] }];
  let attempts = 0, terminated = false;
  const exec = w.port.exec;
  w.port.exec = (op, from, to) => { if (op === 'terminate-job') terminated = true; exec(op, from, to); };
  const store: WorkspaceGcPort = {
    exclusive: fn => fn(), rows: () => [...rows], folders: () => [], freeBytes: () => 8192,
    put: row => { rows[0] = row; }, salvage: () => { assert(terminated); }, unmount: () => {},
    remove: () => { assert(terminated); if (attempts++ === 0) throw Error('ERROR_SHARING_VIOLATION'); rows.pop(); },
    refusal: () => {}, prescription: () => {}, observe: () => {},
  };
  const port = windowsWorkspaceGc(store, w.port), policy = { yellow: 0, red: 0, grace: 0, ttl: 0, quota: 8192, evictionOrder: [] };
  assert.equal(sweepWorkspaceGc(port, policy, 1).refusals, 1);
  assert.equal(rows[0]!.tombstone, true); assert(w.events.some(e => e.startsWith('tombstone:')));
  terminated = false;
  assert.equal(sweepWorkspaceGc(port, policy, 2).refusals, 0); assert.equal(rows.length, 0);
  assert.equal(w.events.filter(e => e === 'terminate-job').length, 2);
}
async function budgetAndDoctor() {
  const w = world('other');
  assert.equal(promoteWindowsWorkspace(w.port, plan).mode, 'virtual'); assert.equal(w.files.size, 1);
  w.port.reserveCopy = () => true;
  assert.equal(promoteWindowsWorkspace(w.port, plan).mode, 'copy');
  for (const enabled of [false, true]) {
    const d = world('NTFS', enabled); windowsWorkspaceDoctor(d.port, 'C:\\capsule-ws');
    assert(d.events.includes('projfs-detected:' + enabled));
    assert.equal(d.events.length, 2); assert(d.events[0]!.startsWith('doctor-proposal:'));
  }
  const collision = world();
  assert.equal(promoteWindowsWorkspace(collision.port, { ...plan, files: [...plan.files, { path: 'SRC\\A.ts', bytes: 1 }] }).mode, 'virtual');
  assert.equal(collision.files.size, 1);
}
export const simWorldScenarios: SimWorldScenario[] = [
  ['GOAL-CAPSULE-WORKSPACE-WINDOWS-PROOF', promotion], ['CAPSULE-WINDOWS-LONG-PATH', longPath],
  ['CAPSULE-WINDOWS-LOCKED-FILE', lockedFile], ['CAPSULE-WINDOWS-BUDGET-DOCTOR', budgetAndDoctor],
].map(([id, run]) => ({ id: id as string, title: id as string, engines: ['graph'],
  run: async () => { await (run as () => Promise<void>)(); return { ok: true }; } }));
