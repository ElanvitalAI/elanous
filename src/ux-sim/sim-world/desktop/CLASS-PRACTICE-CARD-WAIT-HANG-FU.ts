// CLASS-PRACTICE-CARD-WAIT-HANG-FU — r5: a shortcut-style start with no main window, and an ended class practice whose
// restore fails at first, used to hang the startup chain on practiceCardWindow waiting for a window that never loads.
// #48090: the retry card waits for a window only RETRY_CARD_WINDOW_MS so the 3D step still runs; the success line is
// queued until the window loads however late and never holds startup. Real parts: the desktop's own accept IPC
// (registerCodeIpc ⊕ desktopPracticeFor) on a Windows-shaped CODEX_HOME, the real restoreEndedPractice sweep, the real
// notifyEndedPractice ⊕ inAppEndedPracticeCard ⊕ waitForCardWindow wired as main.ts wires them (injectable clock) ·
// fakes: the relay (redeem · me · release) and the window probe. C1 no window + a throwing first sweep → the 60 s
// deadline releases the 3D step (not an infinite wait) while the card keeps waiting. C2 the window loads after the
// deadline → the pending retry card is drawn in-window, [다시 시도] re-runs the real sweep, the success line follows.
// C3 a restored practice with no window → the notice settles at once (nothing held), the one-line card is drawn in the
// late window and never leaks the grant code. 🔗 내부 문서 `COMPUTE-GRANT` §9k
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { desktopPracticeFor, registerCodeIpc, restoreEndedPractice } from '../../../../apps/desktop/src/credit-redeem/code-default-relay.js';
import { PRACTICE_SKILL } from '../../../../apps/desktop/src/credit-redeem/codex-practice.js';
import { RETRY_CARD_WINDOW_MS, inAppEndedPracticeCard, notifyEndedPractice, waitForCardWindow } from '../../../../apps/desktop/src/credit-redeem/ended-practice-notice.js';
import { readSeats, seatsFile } from '../../../kit/compute-grant/client.js';
import type { SimWorldScenario } from '../types.js';

const CODE = 'ELN-AAAA-CCCC';
const TOKEN = 'egs_' + 'T'.repeat(40);
const UNTIL = '2027-01-04T14:59:59.000Z';
const AFTER = () => new Date(Date.parse(UNTIL) + 60_000);      // the morning after the class
const LLM = { provider: 'openrouter-relay', apiBase: 'https://relay.test/llm/openai/v1', providerId: 'elanous-class-relay', profile: 'elanous-class',
  envKey: 'ELANOUS_CLASS_TOKEN', model: 'vendor/text-sim', wireApi: 'responses', key: TOKEN };

type CardRun = (code: string) => Promise<number | boolean>;

function desk(root: string) {
  const codexHome = join(root, 'Users', 'student', '.codex');
  mkdirSync(codexHome, { recursive: true });
  const original = 'model = "their-model"\nmodel_provider = "their-provider"\n';
  writeFileSync(join(codexHome, 'config.toml'), original);
  const codex = { home: join(root, 'Users', 'student'), platform: 'win32' as const, env: { CODEX_HOME: codexHome }, protect: () => {} };
  const userDataDir = join(root, 'userData');
  const calls = { release: 0, me: 0 };
  const fetch = async (url: string | URL | Request): Promise<Response> => {
    const u = String(url);
    if (u.endsWith('/v1/grant/release')) { calls.release++; return Response.json({ released: true }); }
    if (u.endsWith('/v1/grant/me')) { calls.me++; return Response.json({ badge: { from: 'Class credit', jobs: ['llm-key'], left: '$1.20', until: UNTIL, status: 'active' } }); }
    if (!u.endsWith('/v1/grant/redeem')) return new Response('nf', { status: 404 });
    return Response.json({ seat: 'seat_llm', grant: 'g_llm', token: TOKEN, badge: { from: 'Class credit', jobs: ['llm-key'], left: '$2.00', until: UNTIL }, benefit: { kind: 'provider-credential', name: 'Class credit', until: UNTIL }, llm: { ...LLM, limit: '$2.00', expiresAt: UNTIL, via: 'relay' } });
  };
  const handlers = new Map<string, (event: { sender: { id: number } }, ...args: unknown[]) => unknown>();
  const practice = desktopPracticeFor({ located: { command: join(root, 'node'), entry: join(root, 'resources', 'studio-mcp', 'entry.cjs') }, codex, fetch })!;
  registerCodeIpc({ ipcMain: { handle: (ch, fn) => { handlers.set(ch, fn); } }, owns: (id) => id === 7, fallback: 'https://relay.test', fetch,
    optionsFor: (relay) => ({ userDataDir, install: 'install-0000', relay, locale: 'ko' as const, ctx: { codex }, fetch }), practice });
  return {
    accept: () => handlers.get('elanous:grant:accept')!({ sender: { id: 7 } }, CODE, null) as Promise<Record<string, any>>,
    sweep: () => restoreEndedPractice(practice, seatsFile(userDataDir), { fetch, now: AFTER }),
    config: () => readFileSync(join(codexHome, 'config.toml'), 'utf8'),
    skill: () => existsSync(join(codexHome, 'skills', PRACTICE_SKILL, 'SKILL.md')),
    seats: () => readSeats(seatsFile(userDataDir)), calls, original, codex,
  };
}

/** A fake wall clock so the 60 s card deadline is crossed without waiting: pause() advances time. */
function clock() {
  let t = 0;
  return { now: () => t, pause: async (ms: number) => { t += ms; } };
}

/** main.ts wiring: practiceCardWindow probes the app window; the 3D step runs once startup is released. */
function startChain(sweep: () => Promise<unknown>, windowProbe: () => CardRun | undefined, c: ReturnType<typeof clock>, locale: string) {
  const events: string[] = [];
  const cards: string[] = [];
  let release3D!: () => void;
  const startupReleased = new Promise<void>((r) => { release3D = r; });
  const show = inAppEndedPracticeCard((deadlineMs?: number) => waitForCardWindow(windowProbe, deadlineMs ?? Number.POSITIVE_INFINITY, c.now, c.pause), release3D);
  const notice = notifyEndedPractice(sweep as () => Promise<never[]>, show, locale, (l) => events.push(l));
  // main.ts: the startup chain completes when the notice settles (info cards are fire-and-forget, they never hold it).
  void notice.then(() => release3D(), () => release3D());
  let releaseAtMs = -1;
  const threeD = startupReleased.then(() => { releaseAtMs = c.now(); events.push('3d-step-ran'); });
  return { notice, threeD, events, cards, pushCard: (s: string) => cards.push(s), releaseAtMs: () => releaseAtMs };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASS-PRACTICE-CARD-WAIT-HANG-FU',
  title: 'A no-main-window start with an ended class practice never hangs: the 60 s card deadline releases the 3D step and a late window still gets the in-app card',
  async run(ctx) {
    const work = mkdtempSync(join(tmpdir(), 'class-card-wait-'));
    const fail = (why: string, got: unknown) => ({ ok: false as const, diff: `${why}: ${JSON.stringify(got).replaceAll(TOKEN, '[token]').slice(0, 600)}` });
    try {
      // C1 — r5: no main window (shortcut-style start) and the first sweep throws (relay down on the restore path).
      // The 60 s deadline releases the 3D step; the card itself keeps waiting without holding anything.
      {
        const d = desk(join(work, 'c1'));
        const r = await d.accept();
        if (!(r.ok === true && d.skill())) return fail('c1: practice not set up', r);
        const c = clock();
        let sweeps = 0;
        const sweep = async () => { if (++sweeps === 1) throw new Error('relay down\nstack'); return d.sweep(); };
        // The window eventually loads (~65 s in, past the deadline): the pending warning card is delivered there and
        // [나중에] is clicked — the delivery loop must terminate, not spin on microtasks forever.
        let lateRun: CardRun | undefined;
        const windowProbe = () => (c.now() >= 65_000 ? (lateRun ??= (async (code: string) => { chain.pushCard(code); return 1; })) : undefined);
        const chain = startChain(sweep, windowProbe, c, 'ko');
        const won = await Promise.race([chain.threeD.then(() => true), Bun.sleep(5_000).then(() => false)]);
        ctx.recorder.event('class-card.3d-released', { sweeps, events: chain.events });
        if (!won) return fail('c1: the 3D step never ran — the startup chain is hung on the card window', { events: chain.events, sweeps });
        if (chain.releaseAtMs() >= 65_000) return fail('c1: the 3D step was released only by the late window (65 s), not by the 60 s deadline — the deadline repair is not in effect', { releaseAtMs: chain.releaseAtMs() });
        await chain.notice;                                          // the delivery loop must settle, not hang the process
        if (chain.events[0] !== '[desktop] codex-practice ended-class restore threw: relay down') return fail('c1: the throwing sweep was not logged before the card', chain.events);
        if (sweeps !== 1) return fail('c1: sweep ran more than once before any click', sweeps);
      }
      // C2 — the window loads only after the deadline: the pending retry card is drawn in it, [다시 시도] re-runs the real
      // sweep (config.toml back to the student's own bytes, skill out, seat given back), then the one-line success card.
      {
        const d = desk(join(work, 'c2'));
        await d.accept();
        const c = clock();
        let sweeps = 0;
        const sweep = async () => { if (++sweeps === 1) throw new Error('relay down'); return d.sweep(); };
        let run: CardRun | undefined;
        const windowProbe = () => (c.now() >= 70_000 ? (run ??= (async (code: string) => {
          chain.pushCard(code);
          return chain.cards.length === 1 ? 0 : true;          // click [다시 시도], then confirm the info card drew
        })) : undefined);
        const chain = startChain(sweep, windowProbe, c, 'ko');
        await chain.threeD;
        await Promise.race([chain.notice.then(() => true), Bun.sleep(10_000).then(() => false)]);
        ctx.recorder.event('class-card.late-window', { sweeps, cards: chain.cards.length });
        if (sweeps !== 2) return fail('c2: the retry did not re-run the real sweep', sweeps);
        if (chain.cards.length !== 2) return fail('c2: retry card or success line missing in the late window', chain.cards.length);
        if (!chain.cards[0]!.includes('"다시 시도"')) return fail('c2: the retry card is not the in-window one', chain.cards[0]!.slice(0, 200));
        if (!chain.cards[1]!.includes('실습이 끝나 원래 설정으로 돌아갔습니다 · Codex 를 다시 여세요')) return fail('c2: the success line text', chain.cards[1]!.slice(0, 200));
        if (d.config() !== d.original || d.skill() || d.seats().length !== 0 || d.calls.release !== 1) return fail('c2: the real sweep did not restore Codex', { cfg: d.config(), skill: d.skill(), seats: d.seats().length, calls: d.calls });
        for (const card of chain.cards) if (card.includes(CODE)) return fail('c2: the grant code leaked into a card', 'code in card');
      }
      // C3 — a restored practice with no window at all: the notice settles at once, the 3D step runs with no window,
      // and the one-line info card is still drawn once the window finally loads (however late).
      {
        const d = desk(join(work, 'c3'));
        await d.accept();
        const c = clock();
        const chain = startChain(() => d.sweep(), () => (c.now() >= 90_000 ? (async (code: string) => { chain.pushCard(code); return true; }) : undefined), c, 'ko');
        const settled = await Promise.race([chain.notice.then(() => true), Bun.sleep(5_000).then(() => false)]);
        const threeD = await Promise.race([chain.threeD.then(() => true), Bun.sleep(5_000).then(() => false)]);
        c.pause(95_000);                                        // the window loads ~95 s in
        await Bun.sleep(50);
        ctx.recorder.event('class-card.no-window-info', { settled, threeD, cards: chain.cards.length });
        if (!settled || !threeD) return fail('c3: the notice or the 3D step was held by the missing window', { settled, threeD });
        if (chain.cards.length !== 1) return fail('c3: the late window did not get the one-line card', chain.cards.length);
        if (!chain.cards[0]!.includes('실습이 끝나 원래 설정으로 돌아갔습니다 · Codex 를 다시 여세요')) return fail('c3: the info card text', chain.cards[0]!.slice(0, 200));
        if (d.config() !== d.original || d.skill() || d.seats().length !== 0) return fail('c3: the sweep did not restore', { cfg: d.config() });
      }
      return { ok: true };
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  },
}];
