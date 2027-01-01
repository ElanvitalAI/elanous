import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { buildTree, keepMade, takeMade } from '../../../../scripts/release-loop/doctor-remedy-publish.js';
import { createRun, loadRun, readLedger, runDir, stepsFor, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import type { SimWorldScenario } from '../types.js';

const id = 'INSTALL-PART-READY-BEFORE-PUBLISH', repo = resolve(import.meta.dir, '../../../..');
const BUILD = 'install-parts-build', SEND = 'install-parts', SIGN = 'desktop-win-sign';
/** The night of 0.4.32, in minutes: signing ends about an hour before publication, and the folder takes sixteen. */
const MINUTES: Record<string, number> = { prepare: 8, [SIGN]: 50, 'desktop-build': 24, [BUILD]: 16, publish: 2 };
const CLOCK = { rehearsalAt: '2026-12-30T13:00:00.000Z', cutAt: '2026-12-30T19:00:00.000Z', publishAt: '2026-12-30T21:00:00.000Z' };

const planOptions = { railHqHost: null, seatState: '/sim/seat-state', uid: 501, cli: 'elanous', repo: '/r', instanceRoot: '/i', pregateHosts: ['one'] };

/** One release walked from the evening to an hour after publication; `fails` = the steps that answer with an error, every time. */
async function walk(root: string, version: string, fails: readonly string[] = []) {
  const sha = 'c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00', assetsDir = join(root, 'assets'), installer = 'signed installer';
  let now = new Date('2026-12-30T12:55:00.000Z'), pid = 1000;
  const starts: { step: string; at: number; cmd: string }[] = [], ends: Record<string, number> = {}, mail: string[] = [], busy = new Map<number, { step: string; until: number; rcPath: string }>();
  mkdirSync(assetsDir, { recursive: true });
  writeFileSync(join(root, 'cut.sha'), sha);
  writeFileSync(join(assetsDir, 'installer.exe'), installer);
  createRun(root, { version, quick: true, profile: 'normal', clock: CLOCK, notesFile: join(root, 'notes.md'), prepDir: join(root, 'prep') }, now, planOptions);
  const logs = join(runDir(root, version), 'logs'), base = { version, commit: sha };
  const receipts: Record<string, object> = {
    'desktop-build': base, 'desktop-win-feed-stage': base, 'desktop-mac-feed': { ...base, macFeedVerified: true },
    [SIGN]: { ...base, windowsSigned: 'signed', signed: true, signature: 'valid', timestamped: true, assetsDir, installer: 'installer.exe', sha256: createHash('sha256').update(installer).digest('hex') },
    'desktop-feed-publish': { ...base, feedStatus: 'done', feedRunId: '12345678-1234-1234-1234-123456789abc' },
  };
  const deps: ExecDeps = {
    now: () => now, stateRoot: root, mode: () => 'live', planOptions,
    probes: { now: () => now, watch: async () => null, mtimeMs: () => null, readJson: () => ({ sha, ok: true }),
      readLines: () => [JSON.stringify({ poll: `${version}:L-3`, voter: 'OP', answer: 'GO', sha, evidence: 'OP #1' })],
      cells: async () => [], idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => 0, publishedVersions: async () => [version], installedVersion: async () => null },
    detect: async () => null,
    start: (step, cmd, logPath, rcPath) => {
      starts.push({ step: step.id, at: now.getTime(), cmd: String(cmd) });
      writeFileSync(logPath, fails.includes(step.id) ? 'error: the service in one file: 12 problems\n' : `start ${step.id}\n`);
      busy.set(++pid, { step: step.id, until: now.getTime() + (MINUTES[step.id] ?? 1) * 60_000, rcPath });
      return pid;
    },
    alive: p => busy.has(p),
    post: (_to, _kind, body) => { mail.push(body); return `sim#${mail.length}`; },
  };
  while (now.getTime() < Date.parse(CLOCK.publishAt) + 60 * 60_000) {
    for (const [p, work] of busy) if (work.until <= now.getTime()) {
      if (receipts[work.step]) writeFileSync(join(logs, `${work.step}.receipt.json`), JSON.stringify(receipts[work.step]));
      writeFileSync(work.rcPath, `${fails.includes(work.step) ? 1 : 0}\n`);
      ends[work.step] = work.until; busy.delete(p);
    }
    await tickRelease(version, deps);
    now = new Date(now.getTime() + 60_000);
  }
  const state = loadRun(root, version)!, first = (step: string) => starts.find(s => s.step === step), clock = (ms?: number) => ms === undefined ? '-' : new Date(ms).toISOString().slice(11, 16);
  return { state, ends, mail: mail.filter(m => /install part/iu.test(m)), first, cards: readLedger(root, version).filter(r => r.kind === 'card' && /install-parts/u.test(String(r.key))).length,
    seen: Object.fromEntries([SIGN, BUILD, 'publish', SEND].map(s => [s, `${clock(first(s)?.at)}–${clock(ends[s])} ${state.steps[s]?.status ?? 'no such step'} ${state.steps[s]?.by ?? ''}`])) };
}

/** 0.4.32: every new Windows PC of the first twenty minutes would have unpacked 63,000 files on the slow road, because the folder was made after publication. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'The folder for a new Windows PC is made before publication and goes out right after it',
  async run({ universeRoot, recorder }) {
    const wrong = (what: string, seen: unknown) => ({ ok: false as const, reason: what, diff: `${what}: ${JSON.stringify(seen)}` });
    const place = (name: string) => { const dir = join(universeRoot, name); mkdirSync(dir, { recursive: true }); return dir; };

    const good = await walk(place('good'), '0.4.33');
    recorder.event('part.walk', good.seen);
    const made = good.first(BUILD), sent = good.first(SEND), published = good.first('publish');
    if (!made || !sent || !published || good.ends[SIGN]! > made.at || good.ends[BUILD]! >= published.at) return wrong('the part was not made between signing and publication', good.seen);
    if (sent.at < good.ends.publish! || sent.at - good.ends.publish! > 60_000) return wrong('the part did not go out directly after publication', good.seen);
    if (!/ --build-only \S*\/prep\/install-parts$/u.test(made.cmd) || !/ --made \S*\/prep\/install-parts$/u.test(sent.cmd)) return wrong('the two steps do not share one folder', [made.cmd, sent.cmd]);
    if (good.mail.length || good.state.hardStop) return wrong('a good night was reported as a bad one', good.mail);

    // The build fails: the release goes on at the same minute, one line says so, and the part is tried again after publication.
    const bad = await walk(place('bad'), '0.4.33', [BUILD]);
    recorder.event('part.build-failed', { ...bad.seen, mail: bad.mail });
    if (bad.state.hardStop || bad.first('publish')?.at !== published.at || bad.state.steps.publish?.status !== 'done') return wrong('publication waited or stopped for the part', bad.seen);
    if (bad.mail.length !== 1 || !bad.mail[0]!.includes('12 problems') || bad.mail[0]!.includes('\n')) return wrong('the failed build was not said in one line', bad.mail);
    if (bad.first(SEND)?.at !== sent.at) return wrong('nobody tried the part again', bad.seen);
    const both = await walk(place('both'), '0.4.33', [BUILD, SEND]);
    recorder.event('part.both-failed', { ...both.seen, mail: both.mail });
    if (both.state.hardStop || both.state.steps.publish?.status !== 'done' || !both.mail.some(m => m.includes('are missing'))) return wrong('a part that never came was silent, or stopped the release', both);
    // No signed installer: no part, and one line, not two.
    const unsigned = await walk(place('unsigned'), '0.4.33', [SIGN]);
    recorder.event('part.unsigned', { ...unsigned.seen, mail: unsigned.mail });
    if (unsigned.first(BUILD) || unsigned.first(SEND) || unsigned.cards !== 1) return wrong('a part was made for an installer that was not signed', { ...unsigned.seen, cards: unsigned.cards });

    // A cut from before keeps the order it was made with.
    const old = stepsFor({ version: '0.4.32', quick: true, clock: CLOCK, notesFile: '/n', prepDir: '/p' }, planOptions);
    if (old.some(s => s.id === BUILD) || old.find(s => s.id === SEND)?.needs.join() !== `publish,${SIGN}` || old.find(s => s.id === SEND)?.cmd?.includes('--made')) return wrong('an earlier cut was changed', old.find(s => s.id === SEND));

    // The folder between the two steps: taken only for the same package, whole, and finished.
    const home = place('files'), dir = join(home, 'made'), pack = join(home, 'package'), pkg = join(home, 'elanous.tgz');
    mkdirSync(pack); writeFileSync(join(pack, 'package.json'), JSON.stringify({ name: 'elanous', version: '0.4.33' }));
    if (spawnSync('tar', ['-czf', pkg, '-C', home, 'package']).status !== 0) return wrong('the pretend package was not packed', pkg);
    const sum = createHash('sha256').update(readFileSync(pkg)).digest('hex');
    const tree = buildTree(pkg, home, true, o => { if (!o.needService) return null; writeFileSync(o.treeOut!, 'the ready folder'); return o.out!; });
    await keepMade(dir, tree, '0.4.33', sum);
    const taken = await takeMade(dir, '0.4.33', sum), other = [await takeMade(dir, '0.4.33', 'f'.repeat(64)), await takeMade(dir, '0.4.34', sum), await takeMade(join(home, 'none'), '0.4.33', sum)];
    if (!('file' in taken) || other.some(o => 'file' in o)) return wrong('the wrong part was taken, or the right one was not', { taken, other });
    writeFileSync(taken.file, 'the ready f0lder');
    const changed = await takeMade(dir, '0.4.33', sum);
    recorder.event('part.folder', { taken: 'file' in taken, other, changed });
    if ('file' in changed) return wrong('a changed part would have been signed', changed);

    // The program: making asks nobody for a key or the bucket, and a wrong package makes nothing.
    const bin = join(home, 'bin'), log = join(home, 'calls'); mkdirSync(bin);
    for (const name of ['gcloud', 'gh']) writeFileSync(join(bin, name), `#!/bin/sh\necho ${name} >> '${log}'\nexit 1\n`, { mode: 0o755 });
    const program = (...args: string[]) => spawnSync(process.execPath, [join(repo, 'scripts/release-loop/doctor-remedy-publish.ts'), '--package', pkg, ...args], { cwd: repo, encoding: 'utf8', timeout: 60_000, env: { ...process.env, HOME: home, PATH: `${bin}${delimiter}${process.env.PATH}` } });
    const mismatch = program('--min-app', '0.4.34', '--build-only', join(home, 'new')), mixed = program('--min-app', '0.4.33', '--build-only', dir, '--made', dir), sending = program('--min-app', '0.4.33', '--made', dir);
    recorder.event('part.program', { mismatch: mismatch.stderr.slice(-300), mixed: mixed.stderr.slice(-300), sending: sending.stderr.slice(-300) });
    if (mismatch.status === 0 || !mismatch.stderr.includes('does not match release version') || existsSync(join(home, 'new'))) return wrong('a part was made for another version', mismatch.stderr.slice(-400));
    if (mixed.status === 0 || !mixed.stderr.includes('one of them')) return wrong('making and sending were mixed', mixed.stderr.slice(-400));
    if (sending.status === 0 || readFileSync(log, 'utf8').trim() !== 'gcloud') return wrong('sending did not ask the bucket first', { err: sending.stderr.slice(-400), asked: existsSync(log) ? readFileSync(log, 'utf8') : '' });
    return { ok: true };
  },
}];
