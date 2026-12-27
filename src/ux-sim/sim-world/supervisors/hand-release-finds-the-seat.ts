// Exercise the live release wiring in an isolated subprocess: real registry, board and ritual ledger.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stateDirSourceForChild } from '../../../agent/identity-env.js';
import { setElanousConfigDir } from '../../../elanous-config-dir.js';
import { loadHandReleasePolicy, releaseHand } from '../../../kit/hand-release/index.js';
import { liveHandReleaseDeps, ritualLedgerPath } from '../../../kit/hand-release/live.js';
import { addItem, listChecklist, setWriterIf } from '../../../release-loop/checklist.js';
import type { SimWorldScenario } from '../types.js';

function replay(root: string) {
  setElanousConfigDir(root);
  const version = '0.4.7', seat = 'HAND-06', cell = 'SIM-SEAT-RELEASE';
  const seatState = join(root, 'seat-state');
  mkdirSync(seatState, { recursive: true });
  writeFileSync(join(seatState, 'seat-registry.json'), JSON.stringify({ version: 1, seats: [{ address: seat, host: 'local', wake: 'none', replyBody: 'agent', optIn: true }] }));
  addItem(version, { id: cell, title: 'Release fixture', owner: 'OP' });
  if (setWriterIf(version, cell, { expectedOwner: 'OP', expectedWriter: null, to: seat, actor: 'OP', reason: 'fixture' }).outcome !== 'swapped') throw Error('fixture failed');
  const policy = loadHandReleasePolicy();
  const deps = liveHandReleaseDeps(policy, { version, boards: [version], seatStateRoot: seatState });
  const input = { seat, cell, event: 'released' } as const;
  const before = listChecklist(version);
  const missing = releaseHand(input, policy, deps);
  const afterMissing = listChecklist(version);
  const ledger = readFileSync(ritualLedgerPath(), 'utf8');
  const dir = join(root, policy.seatsDir, seat);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'keep.txt'), 'existing work\n');
  const registryPath = join(seatState, 'seat-registry.json');
  writeFileSync(registryPath, JSON.stringify({ version: 1, seats: [{ address: seat, host: 'other-host', wake: 'none', replyBody: 'agent', optIn: true }] }));
  const remote = releaseHand(input, policy, deps);
  const afterRemote = listChecklist(version);
  writeFileSync(registryPath, JSON.stringify({ version: 1, seats: [{ address: seat, host: 'local', wake: 'none', replyBody: 'agent', optIn: true }] }));
  const resolved = deps.seatDir(seat);
  const plain = releaseHand(input, policy, deps);
  const afterPlain = listChecklist(version);
  return { before, afterMissing, missing, ledger, remote, afterRemote, resolved, dir, plain, afterPlain, file: readFileSync(join(dir, 'keep.txt'), 'utf8') };
}
if (import.meta.main) console.log(JSON.stringify(replay(process.argv[2]!)));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HAND-RELEASE-FINDS-THE-SEAT', title: 'Hand release preserves state when its seat is missing',
  async run(ctx) {
    const root = ctx.universeRoot;
    const child = spawnSync(process.execPath, [import.meta.path, root], { encoding: 'utf8', timeout: 30000,
      env: { PATH: process.env.PATH, HOME: root, NODE_ENV: 'production', ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(root) } });
    if (child.status !== 0) throw Error(child.stderr || child.error?.message || 'isolated replay failed');
    const e = JSON.parse(child.stdout) as ReturnType<typeof replay>;
    const checks = {
      missingPartial: e.missing.status === 'partial',
      reasonRecorded: e.ledger.includes('no seat directory for HAND-06'),
      missingBoardUnchanged: JSON.stringify(e.before) === JSON.stringify(e.afterMissing),
      remoteBindingPreserved: e.remote.status === 'partial' && e.remote.errors.some(x => x.includes('remote seat directory')) && JSON.stringify(e.before) === JSON.stringify(e.afterRemote),
      plainFolderResolved: e.resolved === e.dir,
      plainReleaseComplete: e.plain.status === 'done' && e.afterPlain.items.find(i => i.id === 'SIM-SEAT-RELEASE')?.writer === undefined && e.file === 'existing work\n',
    };
    ctx.recorder.event('hand.release.readback', { checks, status: e.plain.status, errors: e.plain.errors });
    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([key]) => key);
    return failed.length ? { ok: false, diff: `Failed: ${failed.join(', ')}` } : { ok: true };
  },
}];
