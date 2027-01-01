import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRun, loadRun, readLedger, saveRun, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// The night of 12-30 on the shipped tick: a Mac build that says nothing for the 23 minutes it always takes was reported to the CEO as stopped.
const MIN = 60_000, VERSION = '0.4.32', START = Date.parse('2026-12-29T19:23:34Z');
const USUAL: Record<string, readonly number[]> = { 'desktop-build': [22, 22, 20, 22, 23], 'desktop-win-sign': [29, 38, 39, 36, 42], prepare: [28, 14, 15, 16, 19] };

interface Night { cards: { key: string; body: string; at: number }[]; mails: { to: string; body: string }[]; rows: ReturnType<typeof readLedger> }
interface Play { running: Record<string, number>; history?: boolean; from: number; until: number; files?: (minute: number) => boolean; exits?: { step: string; minute: number; code: number }; undone?: string[] }

async function night(root: string, play: Play): Promise<Night> {
  let now = new Date(START);
  const clock = { rehearsalAt: '2026-12-29T13:00:00Z', cutAt: '2026-12-29T19:00:00Z', publishAt: '2026-12-29T21:00:00Z' };
  const planOptions = { repo: root, seatState: root, instanceRoot: root, railHqHost: null };
  if (play.history !== false) ['0.4.27', '0.4.28', '0.4.29', '0.4.30', '0.4.31'].forEach((version, i) => {
    const old = createRun(root, { version, quick: true, clock, prepDir: join(root, version), notesFile: join(root, 'notes') }, now, planOptions);
    for (const [step, times] of Object.entries(USUAL)) old.steps[step] = { status: 'done', by: 'graph', startedAt: new Date(START).toISOString(), endedAt: new Date(START + times[i]! * MIN).toISOString() };
    old.done = true; saveRun(root, old);
  });
  const prepDir = join(root, 'prepared');
  const run = createRun(root, { version: VERSION, quick: true, clock, prepDir, notesFile: join(root, 'notes') }, now, planOptions);
  for (const st of Object.values(run.steps)) { st.status = 'done'; st.by = 'synthetic-receipt'; }
  for (const id of ['publish', ...(play.undone ?? [])]) run.steps[id] = { status: 'pending' };
  const logs = join(root, 'release-graph', VERSION, 'logs'), quiet = 'starting\n';
  mkdirSync(logs, { recursive: true });
  for (const [step, at] of Object.entries(play.running)) {
    const startedAt = new Date(START + at * MIN).toISOString();
    run.steps[step] = { status: 'running', pid: 4711, startedAt, lastOutputAt: startedAt, logSize: quiet.length };
    writeFileSync(join(logs, `${step}.log`), quiet);
  }
  run.lastProgressAt = new Date(START + Math.min(...Object.values(play.running)) * MIN).toISOString();
  saveRun(root, run);
  const built = join(prepDir, 'desktop-made', 'source'); mkdirSync(built, { recursive: true });
  const file = join(built, 'part.bin'); writeFileSync(file, 'x'); utimesSync(file, START / 1000, START / 1000);
  const out: Night = { cards: [], mails: [], rows: [] };
  const deps: ExecDeps = {
    stateRoot: root, now: () => now, mode: () => 'live', planOptions, detect: async () => null, alive: () => true, networkUp: () => true,
    healPolicy: { deadPid: { maxRetries: 0 }, network: { maxRetries: 0, waitMin: 1, giveUpAfterMin: 1, patterns: [], tailBytes: 8192 }, neverRetry: [] },
    probes: { now: () => now, readJson: () => null, readLines: () => [], mtimeMs: () => null, watch: async () => null, cells: async () => [], idleSeats: async () => [],
      landedCount: async () => 0, handsUpCount: async () => 0, publishedVersions: async () => [], installedVersion: async () => null },
    post: (to, _kind, body) => { out.mails.push({ to, body }); return 'made-up-mail'; },
    incident: async (key, body) => { out.cards.push({ key, body, at: Math.round((now.getTime() - START) / MIN) }); return true; },
    start: () => { throw new Error('nothing starts in this scene'); },
  };
  for (let minute = play.from; minute <= play.until; minute++) {
    now = new Date(START + minute * MIN);
    if (play.files?.(minute)) utimesSync(file, now.getTime() / 1000, now.getTime() / 1000);
    if (play.exits?.minute === minute) {
      writeFileSync(join(logs, `${play.exits.step}.log`), `${quiet}the packing tool failed`);
      writeFileSync(join(logs, `${play.exits.step}.rc`), String(play.exits.code));
    }
    await tickRelease(VERSION, deps);
  }
  out.rows = readLedger(root, VERSION);
  if (!loadRun(root, VERSION)) throw new Error('the release run is gone');
  return out;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELEASE-LATE-BY-USUAL-TIME',
  title: 'A silent release step is late against its own usual time, and the CEO reads it in plain words',
  async run(ctx) {
    const wrong: string[] = [];
    const see = async (name: string, play: Play, check: (n: Night) => string | null) => {
      const seen = await night(join(ctx.universeRoot, name), play);
      const problem = check(seen);
      ctx.recorder.event('release.night', { name, cards: seen.cards.map(c => ({ at: c.at, body: c.body })), problem });
      if (problem) wrong.push(`${name}: ${problem}, observed ${JSON.stringify(seen.cards)}`);
    };
    const has = (n: Night, i: number, words: string[]) => words.filter(w => !n.cards[i]?.body.includes(w));

    await see('last-night', { running: { 'desktop-build': 0, 'desktop-win-sign': 0 }, from: 12, until: 33 }, n =>
      n.cards.length ? 'expected no word to the CEO while both steps are within their usual time' : null);

    await see('stands-still', { running: { 'desktop-build': 0 }, from: 31, until: 37 }, n => {
      if (n.cards.length !== 1) return 'expected one message about a build that stands still';
      if (n.cards[0]!.at !== 34) return `expected it once 1.5 times the usual 22 minutes have passed (minute 34)`;
      const missing = has(n, 0, ['맥용 앱 만들기', '멈춘 것 같습니다', '평소 22분', '04:23에 시작해 34분째', 'REL', '06:00 발행은 이 일을 기다리지 않으므로']);
      if (missing.length) return `expected the words ${missing.join(' / ')}`;
      if (/[A-Za-z]{4,}/.test(n.cards[0]!.body)) return 'expected no technical English in the message to the CEO';
      return n.mails.filter(m => m.to === 'REL' && m.body.includes('usual 22 min')).length === 1 ? null : 'expected one letter with the evidence to the release seat, got ' + JSON.stringify(n.mails).slice(0, 600);
    });

    await see('slow-then-still', { running: { 'desktop-build': 0 }, from: 32, until: 46, files: m => m <= 38 }, n => {
      if (n.cards.length !== 2) return 'expected one message for slow and one for standing still';
      const missing = [...has(n, 0, ['평소보다 오래 걸리고 있습니다', '일은 계속하고 있습니다']), ...has(n, 1, ['멈춘 것 같습니다'])];
      return missing.length ? `expected the words ${missing.join(' / ')}` : null;
    });

    await see('late-then-stopped', { running: { prepare: 0 }, from: 24, until: 32, exits: { step: 'prepare', minute: 30, code: 1 } }, n => {
      const stop = n.cards.find(c => c.at >= 30);
      return n.cards.length === 2 && stop?.body.includes('실패해서 발행이 멈췄습니다') && stop.body.includes('the packing tool failed') ? null
        : 'expected the real stop to be told although the late step was told before';
    });

    await see('stopped-early', { running: { prepare: 0 }, from: 6, until: 10, exits: { step: 'prepare', minute: 8, code: 1 } }, n =>
      n.cards.length === 1 && n.cards[0]!.at === 8 ? null : 'expected a real failure to be told in the minute it happens');

    await see('before-six', { running: { prepare: 88 }, from: 90, until: 96, undone: ['go'] }, n =>
      n.cards.length === 1 && n.cards[0]!.at === 94 && !has(n, 0, ['06:00 발행이 늦어질 수 있습니다', '설치 파일 만들기']).length ? null
        : 'expected a quiet step whose usual end is after 06:00 to be told before 1.5 times its time');

    await see('never-timed', { running: { 'desktop-build': 0 }, history: false, from: 4, until: 8 }, n =>
      n.cards.length === 1 && n.cards[0]!.at === 6 && n.cards[0]!.body.includes('ETA impact') ? null : 'expected the silence rule for a step nobody has timed');

    return wrong.length ? simWorldFailure(wrong[0]!, wrong.join('\n')) : { ok: true };
  },
}];
