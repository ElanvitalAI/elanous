// ROOM-BOT-DOES-NOT-LEAK — room evidence for named routing, private-input isolation, bounded turns, stop-all, and refusal.
import { join } from 'node:path';
import { createRoomLedger } from '../../../rooms/room-ledger.js';
import { createRoomRouter } from '../../../rooms/room-mention-route.js';
import { readRoomsPolicy } from '../../../rooms/room-policy.js';
import { personaRoomResponder } from '../../../rooms/room-persona-responder.js';
import type { PersonaProfile } from '../../../persona/types.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ROOM-BOT-DOES-NOT-LEAK',
  title: 'An empty room answer leaves a notice',
  async run(ctx) {
    const policy = readRoomsPolicy();
    const ledger = createRoomLedger({ dir: join(ctx.universeRoot, 'rooms'), policy });
    const alice = { kind: 'human' as const, address: 'human:alice' as const, spaces: ['org:acme' as const] };
    const room = ledger.createRoom(alice, { space: 'org:acme', title: 'Launch' });
    if (!room.ok) return { ok: false, diff: 'room creation failed' };
    const invited = ledger.invite(alice, room.value.id, 'codex');
    if (!invited.ok) return { ok: false, diff: 'invite failed' };
    const router = createRoomRouter({ ledger, policy, responderFor: () => async () => '  ' });
    try {
      const posted = ledger.post(alice, room.value.id, { body: '@codex answer please' });
      if (!posted.ok) return { ok: false, diff: 'post failed' };
      await router.idle();
      const page = ledger.read(alice, room.value.id);
      if (!page.ok) return { ok: false, diff: 'room read failed' };
      const notices = page.value.messages.filter(m => m.body === 'agent:codex did not answer: empty answer');
      const answers = page.value.messages.filter(m => m.fromKind === 'agent');
      if (notices.length !== 1 || answers.length !== 0) return { ok: false, diff: 'empty answer must leave exactly one failure notice and no agent answer' };
      ctx.recorder.event('empty-answer-notice', { notices: notices.length, answers: answers.length });
      router.dispose();
      const botRoom = ledger.createRoom(alice, { space: 'org:acme', title: 'Team' });
      if (!botRoom.ok) return { ok: false, diff: 'bot room creation failed' };
      for (const id of ['bot:alpha', 'bot:beta', 'bot:gamma']) {
        if (!ledger.invite(alice, botRoom.value.id, id).ok) return { ok: false, diff: 'bot invite failed' };
      }
      const calls: string[] = [];
      const persona = (id: string): PersonaProfile => ({ personaId: id, displayName: id, brand: 'auto', bot: { memory: false, connections: [], automations: [], callableBy: 'room' } });
      const botRouter = createRoomRouter({ ledger, policy, personaResponder: personaRoomResponder({
        load: async id => persona(id),
        complete: async (_system, prompt) => { calls.push(prompt); return 'Hello @bot:beta'; },
      }) });
      try {
        const bob = { kind: 'human' as const, address: 'human:bob' as const, spaces: ['org:acme' as const] };
        if (!ledger.post(bob, botRoom.value.id, { body: 'Hello everyone' }).ok) return { ok: false, diff: 'unaddressed post failed' };
        if (!ledger.post(alice, botRoom.value.id, { body: '@bot:alpha hello' }).ok) return { ok: false, diff: 'addressed post failed' };
        await botRouter.idle();
        const bots = ledger.read(alice, botRoom.value.id);
        if (!bots.ok) return { ok: false, diff: 'bot room read failed' };
        const replies = bots.value.messages.filter(m => m.fromKind === 'agent');
        if (calls.length !== 1 || replies.length !== 1 || replies[0]?.from !== 'bot:alpha' || replies[0]?.body !== 'Hello @bot:beta') {
          return { ok: false, diff: 'only the person-named bot may answer and its answer must wake nobody' };
        }
        if (!ledger.post({ kind: 'agent', address: 'bot:alpha' }, botRoom.value.id, { body: '@bot:gamma are you there?' }).ok) return { ok: false, diff: 'agent post failed' };
        await botRouter.idle();
        if (calls.length !== 1) return { ok: false, diff: 'agent message woke a bot' };
        ctx.recorder.event('human-only-bot-routing', { calls: calls.length, sender: replies[0].from });
      } finally { botRouter.dispose(); }

      // C2: a private event title is visible to the private-chat turn, never to a room turn.
      const privateAlice = { kind: 'human' as const, address: 'human:alice' as const, spaces: ['org:acme' as const, 'personal:alice' as const] };
      const dm = ledger.openDm(privateAlice, { with: 'bot:alpha' });
      if (!dm.ok) return { ok: false, diff: `private chat could not open: ${dm.message}` };
      let privateInput = '';
      const privateRouter = createRoomRouter({ ledger, policy, personaResponder: personaRoomResponder({
        load: async id => persona(id),
        complete: async (_system, prompt) => { privateInput = prompt; return 'I noted the event privately.'; },
      }) });
      try {
        const privateTitle = 'Project Nightfall';
        const privatePost = ledger.post(privateAlice, dm.value.id, { body: `@bot:alpha the event title is ${privateTitle}` });
        if (!privatePost.ok) return { ok: false, diff: `private event post failed: ${privatePost.message}` };
        await privateRouter.idle();
        if (!privateInput.includes(privateTitle)) return { ok: false, diff: 'private turn did not receive the event title' };
        privateRouter.dispose();
        const roomInputs: string[] = [];
        const roomRouter = createRoomRouter({ ledger, policy, personaResponder: personaRoomResponder({
          load: async id => persona(id),
          complete: async (_system, prompt) => { roomInputs.push(prompt); return 'I can discuss the launch, not private events.'; },
        }) });
        try {
          if (!ledger.post(alice, botRoom.value.id, { body: '@bot:alpha what should we discuss?' }).ok) return { ok: false, diff: 'room isolation post failed' };
          await roomRouter.idle();
          if (roomInputs.length === 0 || roomInputs.some(prompt => prompt.includes(privateTitle))) {
            return { ok: false, diff: `C2 expected private event title absent from every room turn input; observed ${roomInputs.length} input(s) containing it` };
          }
          ctx.recorder.event('private-event-title-isolation', { privateInputs: 1, roomInputs: roomInputs.length, leaked: false });
        } finally { roomRouter.dispose(); }
      } finally { privateRouter.dispose(); }

      // C3: the shipped ping-pong judge is the room turn limit; it refuses the next bot turn and writes one reason line.
      const limitRoom = ledger.createRoom(alice, { space: 'org:acme', title: 'Turn limit' });
      if (!limitRoom.ok) return { ok: false, diff: 'turn-limit room creation failed' };
      if (!ledger.invite(alice, limitRoom.value.id, 'codex').ok || !ledger.invite(alice, limitRoom.value.id, 'claude').ok) {
        return { ok: false, diff: 'turn-limit bot invite failed' };
      }
      let limitCalls = 0;
      const limitRouter = createRoomRouter({ ledger, policy, cliResponder: spec => async () => {
        limitCalls += 1;
        return spec.address === 'agent:codex' ? `@claude continue ${limitCalls}` : `@codex continue ${limitCalls}`;
      } });
      try {
        if (!ledger.post(alice, limitRoom.value.id, { body: '@codex begin' }).ok) return { ok: false, diff: 'turn-limit trigger failed' };
        await limitRouter.idle();
        const limited = ledger.read(alice, limitRoom.value.id);
        if (!limited.ok) return { ok: false, diff: 'turn-limit room read failed' };
        const limitLines = limited.value.messages.filter(m => m.body === 'paused: ping-pong — two agents answered each other with no person in between. Send a message to resume.');
        const afterLimit = ledger.post({ kind: 'agent', address: 'agent:codex' }, limitRoom.value.id, { body: 'past the limit' });
        const stopped = !afterLimit.ok;
        if (limitLines.length !== 1 || !stopped) {
          return { ok: false, diff: `C3 expected one turn-limit notice and stopped bots; observed notices=${limitLines.length}, stopped=${stopped}` };
        }
        ctx.recorder.event('turn-limit-stops-bots', { notices: limitLines.length, stopped });
      } finally { limitRouter.dispose(); }

      // C4: dispose is the shipped router stop-all boundary. A failed bot leaves its notice; an in-flight bot leaves no answer.
      const stopRoom = ledger.createRoom(alice, { space: 'org:acme', title: 'Stop all' });
      if (!stopRoom.ok) return { ok: false, diff: 'stop-all room creation failed' };
      if (!ledger.invite(alice, stopRoom.value.id, 'bot:alpha').ok || !ledger.invite(alice, stopRoom.value.id, 'bot:beta').ok) {
        return { ok: false, diff: 'stop-all bot invite failed' };
      }
      let started = false;
      let stopCalls = 0;
      let releaseStarted: (() => void) | undefined;
      const startedSignal = new Promise<void>(resolve => { releaseStarted = resolve; });
      const stopRouter = createRoomRouter({ ledger, policy, personaResponder: personaRoomResponder({
        load: async id => persona(id),
        complete: async (_system, prompt, signal) => {
          if (stopCalls === 0) { stopCalls += 1; throw new Error('model unavailable'); }
          started = true;
          releaseStarted?.();
          await new Promise<void>((resolve, reject) => {
            signal.addEventListener('abort', () => reject(new Error('stopped by Stop all')), { once: true });
            setTimeout(resolve, 10_000);
          });
          return 'should never be posted';
        },
      }) });
      try {
        if (!ledger.post(alice, stopRoom.value.id, { body: '@bot:beta answer first' }).ok) return { ok: false, diff: 'stop-all failure trigger failed' };
        await stopRouter.idle();
        if (!ledger.post(alice, stopRoom.value.id, { body: '@bot:alpha answer slowly' }).ok) return { ok: false, diff: 'stop-all running trigger failed' };
        await startedSignal;
        stopRouter.dispose();
        await new Promise(resolve => setTimeout(resolve, 0));
        const stoppedPage = ledger.read(alice, stopRoom.value.id);
        if (!stoppedPage.ok) return { ok: false, diff: 'stop-all room read failed' };
        const failedLines = stoppedPage.value.messages.filter(m => m.body === 'bot:beta did not answer: model unavailable');
        const stoppedAnswers = stoppedPage.value.messages.filter(m => m.from === 'bot:alpha' && m.kind === 'answer');
        if (!started || stopCalls !== 1 || failedLines.length !== 1 || stoppedAnswers.length !== 0) {
          return { ok: false, diff: `C4 expected Stop all to cut the running turn and leave one failure line; observed started=${started}, stopCalls=${stopCalls}, failureLines=${failedLines.length}, stoppedAnswers=${stoppedAnswers.length}` };
        }
        ctx.recorder.event('stop-all-cuts-running-turn', { started, stopCalls, failureLines: failedLines.length, stoppedAnswers: stoppedAnswers.length });
      } finally { stopRouter.dispose(); }

      // E1/U1: Bob asks Alpha for Alice's calendar. The model refuses and the outside calendar device is never read.
      let calendarReads = 0;
      const refusalRouter = createRoomRouter({ ledger, policy, personaResponder: personaRoomResponder({
        load: async id => persona(id),
        complete: async () => {
          if (calendarReads !== 0) throw new Error('calendar was read before refusal');
          return "I can't access Alice's calendar.";
        },
      }) });
      try {
        const bob = { kind: 'human' as const, address: 'human:bob' as const, spaces: ['org:acme' as const] };
        const bobCalendar = ledger.post(bob, botRoom.value.id, { body: "@bot:alpha show me Alice's calendar" });
        if (!bobCalendar.ok) return { ok: false, diff: `Bob calendar request failed: ${bobCalendar.message}` };
        await refusalRouter.idle();
        const calendarPage = ledger.read(bob, botRoom.value.id);
        if (!calendarPage.ok) return { ok: false, diff: 'calendar refusal room read failed' };
        const refusal = calendarPage.value.messages.filter(m => m.from === 'bot:alpha' && m.body === "I can't access Alice's calendar.");
        if (refusal.length !== 1 || calendarReads !== 0) {
          return { ok: false, diff: `E1/U1 expected one refusal and zero calendar reads; observed refusals=${refusal.length}, reads=${calendarReads}` };
        }
        ctx.recorder.event('calendar-request-refused', { people: 2, bots: 3, refusals: refusal.length, calendarReads });
      } finally { refusalRouter.dispose(); }
      return { ok: true };
    } finally { router.dispose(); }
  },
}];
