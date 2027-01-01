// SLOT-OWNER-AND-CHILD-GONE — 12-23: a type check on a server was killed together with its compiler, and its line kept 27 GB of the slot
// ledger; the second time in one day, and a person deleted it by hand. Real: the ledger file, the claim, real processes that are killed.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, readdirSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { acquireSlot, liveEntries } from '../../../kit/tsc-radius/index.js';
import { fileSlotPorts, loadTscRadiusPolicy, pidAlive, sessionSurvivors } from '../../../kit/tsc-radius/live.js';
import type { SlotEntry } from '../../../kit/tsc-radius/slot-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const until = async (ok: () => boolean) => { for (let i = 0; i < 100 && !ok(); i++) await new Promise(r => setTimeout(r, 50)); if (!ok()) throw new Error('a process did not start or end'); };
/** Killed and not collected yet: under a first process that collects nobody it stays so. */
const ended = (pid: number) => /^Z/u.test(spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim());
/** A launcher in a session of its own with one child, as a check that came over ssh. The host has room for one check. */
async function world(root: string, change: (e: SlotEntry) => SlotEntry = e => e, proc?: string, list?: (dir: string) => string[]) {
  const policy = loadTscRadiusPolicy().slots, slots = { ...policy, dir: join(root, 'slots'), memReserveGb: 0 }, need = policy.gb['gate-full'];
  const ports = { ...fileSlotPorts(slots, () => {}, true), memory: () => ({ totalGb: need + 1, availableGb: need + 1 }), ...(proc ? { survivors: (e: SlotEntry) => sessionSurvivors(e, proc, list) } : {}) };
  let launcher: ChildProcess | undefined;
  const abort = () => { if (launcher?.pid) { try { process.kill(-launcher.pid, 'SIGKILL'); } catch { /* gone */ } } };
  try {
    launcher = spawn('sh', ['-c', 'sleep 120 & echo $!; wait'], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
    let said = ''; launcher.stdout!.on('data', d => { said += String(d); }); await until(() => /\d+\n/.test(said));
    const child = Number(said), end = async (pid: number) => { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } await until(() => pid === launcher!.pid ? launcher!.signalCode !== null || launcher!.exitCode !== null : !pidAlive(pid) || ended(pid)); };
    const first = acquireSlot('gate-full', { pid: launcher.pid!, owner: 'pregate:killed' }, ports, slots, 0);
    if (!first.ok) throw new Error(first.why);
    ports.write(ports.read().map(change));
    const claim = () => { const r = acquireSlot('gate-full', { pid: process.pid, owner: 'next' }, ports, slots, 0); return { got: r.ok, lines: ports.read().map(e => e.owner) }; };
    const claimEventually = async () => { for (let i = 0; i < 40; i++) { const result = claim(); if (result.got) return result; await new Promise(r => setTimeout(r, 50)); } return claim(); };
    return { claim, claimEventually, killLauncher: () => end(launcher!.pid!), killChild: () => end(child), stop: async () => { await end(launcher!.pid!); await end(child); } };
  } catch (error) {
    abort();
    throw error;
  }
}
const KEPT = JSON.stringify({ got: false, lines: ['pregate:killed'] }), TAKEN = JSON.stringify({ got: true, lines: ['next'] });
const CASES: Record<string, { title: string; run(root: string): Promise<string | null> }> = {
  'BOTH-GONE': { title: 'The launcher and its compiler are both gone: the next claim takes the line away and gets the room', run: async root => {
    const w = await world(root); try { const alive = JSON.stringify(w.claim()); await w.killLauncher(); await w.killChild(); const after = JSON.stringify(await w.claimEventually()); return alive === KEPT && after === TAKEN ? null : JSON.stringify({ alive, after }); } finally { await w.stop(); } } },
  'CHILD-LIVES': { title: 'The launcher is gone and its compiler still runs: the line stays, and goes when the compiler ends', run: async root => {
    const w = await world(root); try { await w.killLauncher(); const child = JSON.stringify(w.claim()); await w.killChild(); const after = JSON.stringify(await w.claimEventually()); return child === KEPT && after === TAKEN ? null : JSON.stringify({ child, after }); } finally { await w.stop(); } } },
  'PID-REUSED': { title: 'Another process has the number of the launcher and nothing of the check is left: the line goes', run: async root => {
    const w = await world(root, e => ({ ...e, pid: process.pid, processIdentity: 'another boot:1' })); try { await w.killLauncher(); await w.killChild(); const after = JSON.stringify(await w.claimEventually()); return after === TAKEN ? null : after; } finally { await w.stop(); } } },
  'NOT-KNOWN': { title: 'A line of an older build, or of another process namespace, says nothing about its compiler: it stays until its lease ends', run: async root => {
    const bad: string[] = [];
    for (const [name, change] of [['old', ({ session: _s, ...e }: SlotEntry) => e], ['elsewhere', (e: SlotEntry) => ({ ...e, session: (e.session ?? 'here 1').replace(/^\S+/u, 'pid:[1]') })]] as const) {
      const w = await world(join(root, name), change); try { await w.killLauncher(); await w.killChild(); const after = JSON.stringify(await w.claimEventually()); if (after !== KEPT) bad.push(`${name}: ${after}`); } finally { await w.stop(); }
    }
    return bad.join(' | ') || null; } },
  'UNREADABLE': { title: 'One process of the host cannot be read: it may be the compiler, so the line stays; read again and gone, the line goes', run: async root => {
    // The process table of the host: 7 is somebody else's, 9 is there and refuses to be read.
    const proc = join(root, 'proc'), row = (session: number, state = 'S') => `1 (a) ${state} 1 1 ${session} 0`;
    for (const d of ['self/ns', '7', '9/stat']) mkdirSync(join(proc, d), { recursive: true });
    symlinkSync('pid:[1]', join(proc, 'self/ns/pid')); writeFileSync(join(proc, '7/stat'), row(7));
    const w = await world(root, e => ({ ...e, session: 'pid:[1] 5' }), proc);
    try {
      await w.killLauncher(); await w.killChild();
      const unread = JSON.stringify(w.claim()), known = sessionSurvivors({ session: 'pid:[1] 7' }, proc);
      renameSync(join(proc, '9'), join(root, 'gone'));
      const read = JSON.stringify(w.claim());
      return unread === KEPT && known === true && read === TAKEN ? null : JSON.stringify({ unread, known, read });
    } finally { await w.stop(); } } },
  'PARENT-ENDS-WHILE-READ': { title: 'The last process of the check starts a child and ends between the list and its reading: the line stays while the child runs', run: async root => {
    const proc = join(root, 'proc'), put = (pid: string, session: number) => { mkdirSync(join(proc, pid), { recursive: true }); writeFileSync(join(proc, pid, 'stat'), `1 (a) S 1 1 ${session} 0`); };
    mkdirSync(join(proc, 'self/ns'), { recursive: true }); symlinkSync('pid:[1]', join(proc, 'self/ns/pid')); put('7', 7); put('20', 5);
    let lists = 0, busy = false;
    const w = await world(root, e => ({ ...e, session: 'pid:[1] 5' }), proc, dir => {
      const names = readdirSync(dir); lists++;
      if (lists === 1) { put('21', 5); renameSync(join(proc, '20'), join(root, 'ended-20')); } // after the list, before the read
      if (busy) { put(String(100 + lists), 8); renameSync(join(proc, String(99 + lists)), join(root, `ended-${lists}`)); } // another process comes and one goes all the time
      return names;
    });
    try {
      await w.killLauncher(); await w.killChild();
      const child = JSON.stringify(w.claim()); renameSync(join(proc, '21'), join(root, 'ended-21'));
      put(String(100 + lists), 8); busy = true; const never = JSON.stringify(w.claim()); busy = false;
      const after = JSON.stringify(w.claim());
      return child === KEPT && never === KEPT && after === TAKEN ? null : JSON.stringify({ child, never, after, lists });
    } finally { await w.stop(); } } },
};
export const CASE_NAMES = Object.keys(CASES);
/** Only Linux tells which processes are left of a session; elsewhere every line waits for its lease, as before. */
export const redOf = async (name: string, root: string): Promise<string | null> => process.platform !== 'linux' && !['NOT-KNOWN', 'UNREADABLE', 'PARENT-ENDS-WHILE-READ'].includes(name) ? null : CASES[name]!.run(root);
export const simWorldScenarios: SimWorldScenario[] = CASE_NAMES.map(name => ({ id: `SLOT-OWNER-GONE-${name}`, title: CASES[name]!.title, async run(ctx) {
  const red = await redOf(name, ctx.universeRoot); ctx.recorder.event('slot-owner-gone', { ok: !red }); return red ? simWorldFailure('the slot ledger differs', red) : { ok: true }; } }));

/** Exercise the production ledger with a synthetic owner and compiler liveness boundary. */
export function syntheticSlotCases(): Record<string, number> {
  const policy = loadTscRadiusPolicy().slots;
  const entry: SlotEntry = { id: 'synthetic', pid: 42, owner: 'synthetic', kind: 'gate-full', gb: 1, startedAt: 1, retainOnOwnerDeath: true, session: 'pid:[1] 42' };
  const count = (owner: boolean, compiler: boolean | undefined) => liveEntries([entry], 2, () => owner, policy, undefined, () => compiler).length;
  return { bothAlive: count(true, true), launcherOnly: count(true, false), compilerOnly: count(false, true), bothGone: count(false, false), unknown: count(false, undefined) };
}
simWorldScenarios.push({ id: 'REBUILD-PR-52134-PROOF', title: 'A slot goes only after its launcher and compiler are gone', async run(ctx) {
  const observed = syntheticSlotCases();
  const expected = { bothAlive: 1, launcherOnly: 1, compilerOnly: 1, bothGone: 0, unknown: 1 };
  ctx.recorder.event('slot-owner-gone', observed);
  return JSON.stringify(observed) === JSON.stringify(expected) ? { ok: true } : simWorldFailure('slot lifecycle differs', JSON.stringify({ observed, expected }));
} });
