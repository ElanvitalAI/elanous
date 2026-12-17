// GOAL-RTCU-OUTPUT-FIRST-CARD-PROOF (0.4.19 · RTCU-OUTPUT-FIRST-CARD · SKYDIVE-RESPONSE §0a ①).
//
// U1 — five synthetic spoken instructions (three succeed · one fails · one needs a human) go through the landed
// computer-use adapter (dry-run, fake Freefall brain) and come back as five cards. The user's focused window never
// changes; the chat sees only the «생각 중» line per run; no card carries a tool line or the gateway key.
// E1 edges as synthetic events — a provider that throws, and a provider that steals focus — each still end in one
// card with a blocked step and one human action (no silent failure).
import { createComputerUseProvider } from '../../../graph-runner/capability-providers/computer-use.js';
import type { GraphCapabilityProvider } from '../../../graph-runner/capabilities.js';
import {
  OUTPUT_CARD_KIND, REPLAY_LABEL, THINKING_LINE, renderOutputCard, runOutputFirstCard,
  type OutputCard, type OutputCardStatus, type SpokenInstruction,
} from '../../../rtcu/output-first-card.js';
import { fakeBrain } from '../graph/rtcu-capability-adapter.js';
import type { SimWorldScenario } from '../types.js';

type Wiring = 'ok' | 'offline' | 'no-key';
interface Case { readonly instruction: SpokenInstruction; readonly wiring: Wiring; readonly expect: OutputCardStatus }

export const OUTPUT_FIRST_CASES: readonly Case[] = [
  { instruction: { say: '보고서 표지 제목을 굵게', app: 'Pages' }, wiring: 'ok', expect: 'done' },
  { instruction: { say: '오늘 회의 메모를 새 노트로', app: 'Notes' }, wiring: 'ok', expect: 'done' },
  { instruction: { say: '다운로드 폴더를 이름순으로', app: 'Finder', irreversible: ['delete'] }, wiring: 'ok', expect: 'done' },
  { instruction: { say: '발표 자료를 PDF 로 내보내기', app: 'Keynote' }, wiring: 'offline', expect: 'failed' },
  { instruction: { say: '메일 초안을 정리', app: 'Mail' }, wiring: 'no-key', expect: 'needs-human' },
];

/** A fake window manager. Only the user moves focus; a background run must not. */
export function fakeDesktop(start = 'user:Report.docx') {
  let focused = start;
  return {
    focus: { current: () => focused },
    steal(app: string) { focused = `run:${app}`; },
  };
}

export function providerFor(wiring: Wiring, app: string): { provider: GraphCapabilityProvider; key: string } {
  const brain = fakeBrain();
  brain.session.targetApp = app;
  if (wiring === 'offline') brain.host.bind = async () => { throw new Error('offline'); };
  return { provider: createComputerUseProvider(wiring === 'no-key' ? undefined : brain.host), key: brain.host.gateway.key };
}

function fail(reason: string, detail: unknown): { ok: false; reason: string; diff: string } {
  return { ok: false, reason, diff: JSON.stringify(detail) };
}

/** Every card-level promise of the contract, checked for one card. Returns the broken promise or null. */
export function cardPromiseBroken(card: OutputCard, want: OutputCardStatus, progress: readonly string[], key: string): string | null {
  const text = renderOutputCard(card);
  const json = JSON.stringify(card);
  if (card.kind !== OUTPUT_CARD_KIND) return 'not an output card';
  if (card.status !== want) return `status ${card.status} != ${want}`;
  if (card.focus.changed) return 'focus changed';
  if (progress.some(line => line !== THINKING_LINE) || !progress.length) return 'progress leaked more than the thinking line';
  if (text.includes('click') || json.includes('"lines"')) return 'tool line reached the card';
  if (json.includes(key)) return 'gateway key reached the card';
  if (card.replay.label !== REPLAY_LABEL || !card.replay.href) return 'replay link missing';
  if (want === 'done' && (card.blocked || !card.evidence.frameHashes.length || !card.evidence.steps)) return 'done card without evidence';
  if (want !== 'done' && (!card.blocked?.what || !card.blocked.humanAction || !text.includes(card.blocked.humanAction))) {
    return 'blocked card without one human action';
  }
  return null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-OUTPUT-FIRST-CARD-PROOF',
  title: 'Five spoken instructions → five result cards · focus unchanged · tool lines hidden · failures are cards',
  async run(ctx) {
    const desktop = fakeDesktop();
    const startFocus = desktop.focus.current();
    const cards: OutputCard[] = [];
    for (const [index, item] of OUTPUT_FIRST_CASES.entries()) {
      const progress: string[] = [];
      const { provider, key } = providerFor(item.wiring, item.instruction.app);
      const card = await runOutputFirstCard(item.instruction,
        { graph: 'rtcu-output-first', run: `seed${ctx.seed}-${index}`, node: 'hand' },
        { provider, focus: desktop.focus, onProgress: line => progress.push(line) });
      const broken = cardPromiseBroken(card, item.expect, progress, key);
      if (broken) return fail(broken, card);
      cards.push(card);
    }
    const tally = Object.fromEntries((['done', 'failed', 'needs-human'] as const).map(status =>
      [status, cards.filter(card => card.status === status).length]));
    const wanted = Object.fromEntries((['done', 'failed', 'needs-human'] as const).map(status =>
      [status, OUTPUT_FIRST_CASES.filter(item => item.expect === status).length]));
    ctx.recorder.event('rtcu.output-cards', { cards: cards.length, tally, focus: desktop.focus.current() });
    if (cards.length !== OUTPUT_FIRST_CASES.length || JSON.stringify(tally) !== JSON.stringify(wanted)) {
      return fail('card count mismatch', { tally, wanted });
    }
    if (desktop.focus.current() !== startFocus) return fail('user focus moved', desktop.focus.current());

    // E1 edge — the provider itself throws.
    const throwing: GraphCapabilityProvider = async () => { throw new Error('synthetic crash'); };
    const crashProgress: string[] = [];
    const crash = await runOutputFirstCard({ say: '표 정리', app: 'Numbers' },
      { graph: 'rtcu-output-first', run: `seed${ctx.seed}-crash`, node: 'hand' },
      { provider: throwing, focus: desktop.focus, onProgress: line => crashProgress.push(line) });
    const crashBroken = cardPromiseBroken(crash, 'failed', crashProgress, 'fixture-only');
    ctx.recorder.event('rtcu.output-card.crash', { status: crash.status, blocked: crash.blocked?.what });
    if (crashBroken) return fail(`crash: ${crashBroken}`, crash);

    // E1 edge — a run that steals the user's focus is a failed card, never «done».
    const { provider: honest } = providerFor('ok', 'Pages');
    const stealing: GraphCapabilityProvider = async context => {
      desktop.steal('Pages');
      return honest(context);
    };
    const stolen = await runOutputFirstCard({ say: '표지 제목 굵게', app: 'Pages' },
      { graph: 'rtcu-output-first', run: `seed${ctx.seed}-steal`, node: 'hand' },
      { provider: stealing, focus: desktop.focus });
    ctx.recorder.event('rtcu.output-card.focus-steal', { status: stolen.status, changed: stolen.focus.changed });
    if (stolen.status !== 'failed' || !stolen.focus.changed || !stolen.blocked?.humanAction) {
      return fail('focus steal was not a failed card', stolen);
    }
    return { ok: true };
  },
}];
