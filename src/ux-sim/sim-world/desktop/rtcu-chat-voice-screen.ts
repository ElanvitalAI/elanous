// RTCU-CHAT-VOICE-SCREEN (0.4.23) — chat voice (on-device STT first) or typed text → one background computer-use run → one result card,
// behind a first-use disclosure + consent.
//
// U1 (test universe): a synthetic voice transcript and a typed line go through the REAL chat gate
// (apps/pwa/src/lib/chat-screen-gate.ts) into the real output-first-card run on a fake brain, and each ends in exactly one card.
// E1 edges: declining consent → 0 runs · no on-device STT → «type the task instead» · irreversible step → chat confirmation ·
// Esc twice → one stopped card · Esc presses too far apart only re-arm · the live overlay is folded until the user opens it.
// Expected values below are literals, never read back from the product.
import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createScreenChatGate, type ScreenChatCard, type ScreenChatEvent, type ScreenConsentStore, type ScreenInstruction,
} from '../../../../apps/pwa/src/lib/chat-screen-gate.js';
import { createComputerUseProvider } from '../../../graph-runner/capability-providers/computer-use.js';
import { runOutputFirstCard } from '../../../rtcu/output-first-card.js';
import { fakeBrain } from '../graph/rtcu-capability-adapter.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TEXT_LINE = ':screen Pages: make the cover title bold';
const VOICE_TRANSCRIPT = 'Elanous, Notes: create a note with today meeting memo';
const DELETE_LINE = ':screen Finder: delete the old downloads';
const STT_MISSING = 'On-device speech recognition is unavailable. Type the task instead.';

/** A fake clock the scene moves by hand. */
function clock(start = 0) {
  let t = start;
  return { now: () => t, set(next: number) { t = next; } };
}

/** Consent persisted in the test universe, like a profile setting would be. */
function fileConsent(path: string): ScreenConsentStore {
  return {
    granted: () => existsSync(path) && (JSON.parse(readFileSync(path, 'utf8')) as { granted?: boolean }).granted === true,
    grant: () => writeFileSync(path, JSON.stringify({ granted: true })),
  };
}

export function harness(root: string, seed: number, opts: { allow?: boolean; confirm?: boolean; stall?: boolean } = {}) {
  mkdirSync(root, { recursive: true });
  const events: ScreenChatEvent[] = [];
  const instructions: ScreenInstruction[] = [];
  const executed: string[] = [];
  const time = clock();
  let runs = 0;
  const focus = { current: () => 'user:Report.docx' };
  const gate = createScreenChatGate({
    consent: fileConsent(join(root, 'screen-consent.json')),
    providers: { screen: 'the configured gateway', voice: 'the configured speech service' },
    ask: async () => opts.allow ?? true,
    confirm: async () => opts.confirm ?? true,
    emit: event => events.push(event),
    now: time.now,
    async run(instruction, control) {
      runs += 1;
      instructions.push(instruction);
      const brain = fakeBrain();
      brain.session.targetApp = instruction.app;
      if (opts.stall) {
        brain.session.execute = (_cmd, signal) => new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      }
      const card = await runOutputFirstCard(
        { say: instruction.say, app: instruction.app, irreversible: instruction.irreversible },
        { graph: 'rtcu-chat-screen', run: `seed${seed}-${runs}`, node: 'hand' },
        { provider: createComputerUseProvider(brain.host), focus, onProgress: control.onProgress, signal: control.signal },
      );
      executed.push(...brain.executed);
      return card;
    },
  });
  return { gate, events, instructions, executed, time, runs: () => runs };
}

const types = (events: readonly ScreenChatEvent[]) => events.map(event => event.type).join(',');
const cards = (events: readonly ScreenChatEvent[]) =>
  events.flatMap(event => event.type === 'card' ? [event.card] : []);
const fail = (reason: string, detail: unknown) => simWorldFailure(reason, JSON.stringify(detail));
const tick = () => new Promise<void>(resolve => setImmediate(resolve));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-CHAT-VOICE-SCREEN',
  title: 'Chat voice or typed screen task: consent gate, one result card, Esc twice stops',
  async run(ctx) {
    const root = (name: string) => join(ctx.universeRoot, `chat-voice-screen-${ctx.seed}`, name);

    // E1 — declining the first-use disclosure starts nothing.
    const declined = harness(root('declined'), ctx.seed, { allow: false });
    const declinedResult = await declined.gate.submit({ text: TEXT_LINE, via: 'text' });
    ctx.recorder.event('rtcu.chat-voice-screen.declined', { runs: declined.runs(), events: types(declined.events) });
    if (declinedResult.state !== 'declined' || declined.runs() !== 0 || declined.executed.length !== 0
      || types(declined.events) !== 'disclosure,declined' || cards(declined.events).length !== 0) {
      return fail('declining consent must leave 0 runs and 0 cards', { declinedResult, events: declined.events });
    }
    const shown = declined.events[0];
    if (shown?.type !== 'disclosure' || !shown.disclosure.lines.some(line => line === 'Screen frames of the target app are sent to the configured gateway.')
      || !shown.disclosure.lines.some(line => line === 'Voice is recognized on this device when possible; otherwise audio goes to the configured speech service.')) {
      return fail('disclosure must name where screen and voice go', shown);
    }
    const redeclined = await declined.gate.submit({ text: TEXT_LINE, via: 'text' });
    if (redeclined.state !== 'declined' || declined.runs() !== 0) return fail('a declined user is asked again, never run', redeclined);

    // U1 — typed line, first use: disclosure → consent → «thinking» → exactly one card; the second run needs no disclosure.
    const typed = harness(root('typed'), ctx.seed);
    const first = await typed.gate.submit({ text: TEXT_LINE, via: 'text' });
    const second = await typed.gate.submit({ text: TEXT_LINE, via: 'text' });
    ctx.recorder.event('rtcu.chat-voice-screen.typed', { runs: typed.runs(), events: types(typed.events) });
    if (first.state !== 'card' || second.state !== 'card') return fail('typed run did not end in a card', { first, second });
    if (types(typed.events) !== 'disclosure,thinking,card,thinking,card' || typed.runs() !== 2 || cards(typed.events).length !== 2) {
      return fail('first use shows the disclosure once; each run is one thinking line and one card', types(typed.events));
    }
    const line = typed.events.find(event => event.type === 'thinking');
    if (line?.type !== 'thinking' || line.line !== 'Thinking…') return fail('the only progress line is «thinking»', line);
    const card: ScreenChatCard = first.card;
    if (card.status !== 'done' || card.app !== 'Pages' || card.title !== 'make the cover title bold' || card.focus.changed
      || card.stopped || JSON.stringify(card).includes('click 12 34') || JSON.stringify(card).includes('fixture-only')) {
      return fail('typed card broke a promise (status · app · focus · hidden command lines · key)', card);
    }
    if (typed.executed.join('|') !== 'click 12 34|click 12 34' || typed.instructions[0]?.app !== 'Pages') {
      return fail('the fake brain received the typed instruction', { executed: typed.executed, instructions: typed.instructions });
    }
    if (typed.gate.overlayExpanded()) return fail('the live overlay must start folded', null);
    if (!typed.gate.toggleOverlay() || typed.events.at(-1)?.type !== 'overlay') return fail('the user opening the overlay shows the live view', typed.events.at(-1));

    // U1 — synthetic voice transcript (on-device STT) → fake brain run → one card.
    const voice = harness(root('voice'), ctx.seed);
    const heard = voice.gate.hearVoice({ local: true, transcript: VOICE_TRANSCRIPT });
    if (heard.state !== 'transcript' || heard.text !== VOICE_TRANSCRIPT) return fail('local transcript was not accepted', heard);
    const spoken = await voice.gate.submit({ text: heard.text, via: 'voice' });
    ctx.recorder.event('rtcu.chat-voice-screen.voice', { runs: voice.runs(), events: types(voice.events) });
    if (spoken.state !== 'card' || spoken.card.status !== 'done' || spoken.card.app !== 'Notes'
      || spoken.card.title !== 'create a note with today meeting memo' || types(voice.events) !== 'addressee,disclosure,thinking,card' || voice.runs() !== 1) {
      return fail('voice transcript did not end in one done card', { spoken, events: types(voice.events) });
    }
    const ordinary = await voice.gate.submit({ text: 'what is the weather', via: 'text' });
    if (ordinary.state !== 'ignored' || voice.runs() !== 1) return fail('ordinary chat must not start a screen run', ordinary);

    // E1 — no on-device STT → type the task instead; nothing runs.
    const noStt = harness(root('no-stt'), ctx.seed);
    const unheard = noStt.gate.hearVoice({ local: false });
    ctx.recorder.event('rtcu.chat-voice-screen.no-local-stt', { runs: noStt.runs() });
    if (unheard.state !== 'type-instead' || unheard.message !== STT_MISSING || noStt.runs() !== 0 || types(noStt.events) !== 'type-instead') {
      return fail('missing on-device STT must say «type the task instead»', { unheard, events: noStt.events });
    }

    // E1 — irreversible step → chat confirmation; «no» = 0 runs, «yes» = one card that lists the step.
    const refuse = harness(root('irreversible-no'), ctx.seed, { confirm: false });
    const refused = await refuse.gate.submit({ text: DELETE_LINE, via: 'text' });
    if (refused.state !== 'declined' || refuse.runs() !== 0 || types(refuse.events) !== 'disclosure,confirm,declined') {
      return fail('declined irreversible confirmation must leave 0 runs', { refused, events: types(refuse.events) });
    }
    const confirmEvent = refuse.events[1];
    if (confirmEvent?.type !== 'confirm' || confirmEvent.irreversible.join(',') !== 'delete') return fail('confirmation names the step', confirmEvent);
    const accept = harness(root('irreversible-yes'), ctx.seed);
    const accepted = await accept.gate.submit({ text: DELETE_LINE, via: 'text' });
    ctx.recorder.event('rtcu.chat-voice-screen.irreversible', { runs: accept.runs(), events: types(accept.events) });
    if (accepted.state !== 'card' || accepted.card.irreversible.join(',') !== 'delete' || types(accept.events) !== 'disclosure,confirm,thinking,card') {
      return fail('confirmed irreversible run must end in one card listing the step', { accepted, events: types(accept.events) });
    }

    // E1 — Esc twice → exactly one stopped card.
    const stop = harness(root('stop'), ctx.seed, { stall: true });
    if (stop.gate.escape() !== 'idle') return fail('Esc with nothing running does nothing', null);
    const running = stop.gate.submit({ text: TEXT_LINE, via: 'text' });
    for (let i = 0; i < 50 && !stop.events.some(event => event.type === 'thinking'); i += 1) await tick();
    stop.time.set(1000);
    const armed = stop.gate.escape();
    stop.time.set(6000); // too late: the first press expired, this one only re-arms
    const rearmed = stop.gate.escape();
    stop.time.set(6200);
    const stopping = stop.gate.escape();
    const stopped = await running;
    ctx.recorder.event('rtcu.chat-voice-screen.stopped', { runs: stop.runs(), events: types(stop.events) });
    if (armed !== 'armed' || rearmed !== 'armed' || stopping !== 'stopping') return fail('Esc must arm, re-arm after the window, then stop', { armed, rearmed, stopping });
    if (stopped.state !== 'stopped' || stop.runs() !== 1 || cards(stop.events).length !== 1
      || types(stop.events) !== 'disclosure,thinking,stop-armed,stop-armed,card') {
      return fail('Esc twice must end in exactly one stopped card', { stopped, events: types(stop.events) });
    }
    const stoppedCard = stopped.card;
    if (stoppedCard.stopped !== true || stoppedCard.status !== 'failed' || stoppedCard.evidence.stopReason !== 'stopped by user'
      || stoppedCard.result !== 'Stopped — you pressed Esc twice.' || stoppedCard.blocked?.humanAction !== 'Ask again when you want it to continue.'
      || stoppedCard.buttons.some(button => !button.disabled) || stop.gate.running()) {
      return fail('stopped card shape', stoppedCard);
    }
    return { ok: true };
  },
}];
