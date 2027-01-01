import { join } from 'node:path';
import { createRequire } from 'node:module';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

async function run(ctx: SimWorldScenarioContext) {
  try {
    const [
      { clonePreset, editPersona },
      { parsePersonaYaml },
      { ChatClock, chatClockPolicy },
      { openSchedulesDb },
      {
        startSecretaryFirstRun,
        submitSecretaryCalendarStep,
        submitSecretaryMorningStep,
        closeSecretaryFirstRunHalfway,
        resumeSecretaryFromConnections,
        updateSecretaryGuessedSettings,
        buildSecretaryMailDraft,
        wakeSecretaryMorning,
        stopSecretaryMorning,
      },
    ] = await Promise.all([
      import('../../../persona/presets.js'),
      import('../../../persona/loader.js'),
      import('../../../domains/chat-clock.js'),
      import('../../../domains/schedule-registry.js'),
      import('../../../secretary/first-run.js'),
    ]);

    const root = join(ctx.universeRoot, `secretary-${ctx.seed}`);
    const personaDir = join(root, 'personas');
    const openDb = () => openSchedulesDb(join(root, 'schedules.db'));

    // C1: Two questions and four presses end with the first card within 30 seconds
    const startedAt = Date.now();
    const bot = clonePreset('secretary', 'Secretary', { dir: personaDir });

    let readMode: 'ok' | 'fail-once-then-ok' | 'unreachable' = 'ok';
    let readAttempts = 0;
    const sampleSchedule = {
      ok: true as const,
      events: [
        { id: 'e1', title: 'Standup', start: '2030-01-01T09:00:00+09:00', end: '2030-01-01T09:30:00+09:00', day: 'today' as const },
        { id: 'e2', title: 'Design sync', start: '2030-01-01T10:00:00+09:00', end: '2030-01-01T11:00:00+09:00', day: 'today' as const },
        { id: 'e3', title: '1:1', start: '2030-01-01T10:00:00+09:00', end: '2030-01-01T10:30:00+09:00', day: 'today' as const },
        { id: 'e4', title: 'Planning', start: '2030-01-02T11:00:00+09:00', end: '2030-01-02T12:00:00+09:00', day: 'tomorrow' as const },
      ],
      clashes: [{ time: '10:00', titles: ['Design sync', '1:1'] }],
      free: [{ start: '14:00', end: '16:00' }],
    };

    const readSchedule = async (_input: { botId: string; connection: string; from: string; to: string; timeZone: string }) => {
      readAttempts += 1;
      if (readMode === 'unreachable') return { ok: false as const, reason: 'unreachable' as const };
      if (readMode === 'fail-once-then-ok' && readAttempts === 1) return { ok: false as const, reason: 'unreachable' as const };
      return sampleSchedule;
    };

    const sheet = startSecretaryFirstRun({
      botId: bot.personaId,
      locale: ctx.seed % 2 === 0 ? 'ko-KR' : 'en-US',
      timeZone: 'Asia/Seoul',
    });
    if (sheet.step !== 1 || sheet.question !== 'Which calendar?' || !sheet.options.includes('address') || !sheet.options.includes('file') || !sheet.options.includes('later')) {
      throw new Error('Step 1 must ask "Which calendar?" with address, file, later');
    }

    // Press 1 & 2: choose address & connect calendar
    const afterStep1 = await submitSecretaryCalendarStep(sheet, {
      choice: 'address',
      connectionName: 'cal-main',
      address: 'https://example.org/calendar.ics',
      personaDir,
      readSchedule,
    });
    if (afterStep1.step !== 2 || afterStep1.question !== 'When in the morning?' || afterStep1.defaultTime !== '08:00') {
      throw new Error('Step 2 must ask "When in the morning?" with 08:00 filled in');
    }

    // Press 3 & 4: confirm 08:00 & start
    const firstRun = await submitSecretaryMorningStep(afterStep1, {
      time: '08:00',
      weekends: false,
      root,
      personaDir,
      sessionId: `chat-${ctx.seed}`,
      hasAiConnection: true,
      readSchedule,
    });
    const elapsedMs = Date.now() - startedAt;
    if (elapsedMs > 30_000) throw new Error(`First card took ${elapsedMs}ms (> 30s)`);
    if (!firstRun.card.today.length || !firstRun.card.tomorrow.length || !firstRun.card.clashes.length || !firstRun.card.free.length) {
      throw new Error('First card must show today, tomorrow, clashes, and free times');
    }
    if (!firstRun.card.guessed.name || !firstRun.card.guessed.language || !firstRun.card.guessed.timeZone || !firstRun.card.guessed.workingHours) {
      throw new Error('First card must show guessed name, language, timeZone, and workingHours');
    }
    if (firstRun.card.aiOffer !== null) {
      throw new Error('Member with AI connection should not be shown AI connect offer');
    }

    // Guessed settings can be changed under the card
    const updatedCard = updateSecretaryGuessedSettings(firstRun.card, { timeZone: 'UTC', workingHours: '10:00-19:00' });
    if (updatedCard.guessed.timeZone !== 'UTC' || updatedCard.guessed.workingHours !== '10:00-19:00') {
      throw new Error('Guessed settings could not be changed under the card');
    }

    // Mail draft opens in the person's own mail program; nothing is sent
    const mailDraft = buildSecretaryMailDraft({
      to: 'team@example.org',
      subject: 'Daily schedule',
      body: 'Here is today schedule.',
    });
    if (!mailDraft.mailtoUrl.startsWith('mailto:team@example.org?') || mailDraft.sent !== false) {
      throw new Error('Mail draft must produce mailto URL and never send');
    }

    // C2: A member without an AI connection gets the same card + one line offering to connect an AI
    const botNoAi = clonePreset('secretary', 'SecretaryNoAi', { dir: personaDir });
    const sheetNoAi = startSecretaryFirstRun({ botId: botNoAi.personaId, locale: 'en-US', timeZone: 'Asia/Seoul' });
    const step2NoAi = await submitSecretaryCalendarStep(sheetNoAi, {
      choice: 'address',
      connectionName: 'cal-noai',
      address: 'https://example.org/calendar.ics',
      personaDir,
      readSchedule,
    });
    const noAiRun = await submitSecretaryMorningStep(step2NoAi, {
      time: '08:00',
      weekends: false,
      root,
      personaDir,
      sessionId: `chat-noai-${ctx.seed}`,
      hasAiConnection: false,
      readSchedule,
    });
    if (
      JSON.stringify(noAiRun.card.today) !== JSON.stringify(firstRun.card.today)
      || JSON.stringify(noAiRun.card.tomorrow) !== JSON.stringify(firstRun.card.tomorrow)
      || JSON.stringify(noAiRun.card.clashes) !== JSON.stringify(firstRun.card.clashes)
      || JSON.stringify(noAiRun.card.free) !== JSON.stringify(firstRun.card.free)
    ) {
      throw new Error('Member without AI connection must get the same schedule card');
    }
    if (!noAiRun.card.aiOffer || !noAiRun.card.aiOffer.offered) {
      throw new Error('Member without AI connection must see one line offering to connect an AI');
    }

    // C3: The morning card is one row in schedule_registry naming the bot; comes once at chosen time, never after switched off
    const db = openDb();
    try {
      const rows = db.query('SELECT id, name, enabled FROM schedule_registry WHERE id = ?').all(firstRun.scheduleId!) as Array<{ id: string; name: string; enabled: number }>;
      if (rows.length !== 1 || !rows[0]!.name.includes(bot.personaId) || rows[0]!.enabled !== 1) {
        throw new Error('Morning card must be one enabled row in schedule_registry naming the bot');
      }
      // Disable the noAi schedule so only firstRun fires in clock checks
      await stopSecretaryMorning(noAiRun.scheduleId!, { root });
      db.run('UPDATE chat_clock SET since=? WHERE id=?', ['2029-12-31T00:00:00.000Z', firstRun.scheduleId!]);
    } finally {
      db.close();
    }

    const emittedCards: Array<{ errorReason?: string; today: unknown[] }> = [];
    let now = new Date('2030-01-01T08:00:00+09:00');
    const clockDeps = {
      openDb,
      policy: chatClockPolicy(),
      now: () => now,
      hasConversation: () => true,
      turn: async () => { throw new Error('morning card must not call an AI turn'); },
      secretary: async (job: { id: string }, due: string) => {
        await wakeSecretaryMorning(job.id, due, {
          root,
          personaDir,
          claimed: true,
          readSchedule,
          emitCard: async (card) => { emittedCards.push(card); },
        });
      },
    };
    const clock1 = new ChatClock(clockDeps);
    const clock2 = new ChatClock(clockDeps);

    await Promise.all([clock1.check(), clock2.check()]);
    const cards = (): number => emittedCards.length; // the list grows between the looks
    if (cards() !== 1) {
      throw new Error(`Expected morning card once at chosen time, got ${emittedCards.length}`);
    }

    // E1: Calendar cannot be read in the morning: one more try, then the card says why
    readAttempts = 0;
    readMode = 'fail-once-then-ok';
    now = new Date('2030-01-02T08:00:00+09:00');
    await clock1.check();
    if (readAttempts !== 2 || cards() !== 2 || emittedCards[1]!.errorReason) {
      throw new Error('Transient morning failure must retry once and succeed on second try');
    }

    readAttempts = 0;
    readMode = 'unreachable';
    now = new Date('2030-01-03T08:00:00+09:00');
    await clock1.check();
    if (readAttempts !== 2 || cards() !== 3 || emittedCards[2]!.errorReason !== 'unreachable') {
      throw new Error('Persistent morning failure must retry once (2 attempts) then emit card saying why');
    }

    // Switch off -> never comes again
    await stopSecretaryMorning(firstRun.scheduleId!, { root });
    readMode = 'ok';
    now = new Date('2030-01-04T08:00:00+09:00');
    if (await clock1.check() !== 0 || cards() !== 3) {
      throw new Error('Morning card fired after it was switched off');
    }

    // C4: A sheet closed half way keeps the bot, and the connections tab goes on from there
    const halfBot = clonePreset('secretary', 'HalfwaySecretary', { dir: personaDir });
    const halfSheet = startSecretaryFirstRun({ botId: halfBot.personaId, locale: 'ko-KR', timeZone: 'Asia/Seoul' });
    const halfStep2 = await submitSecretaryCalendarStep(halfSheet, {
      choice: 'address',
      connectionName: 'cal-half',
      address: 'https://example.org/half.ics',
      personaDir,
      readSchedule,
    });
    closeSecretaryFirstRunHalfway(halfStep2, { root });

    const { readFileSync } = await import('node:fs');
    const savedHalf = parsePersonaYaml(readFileSync(halfBot.path, 'utf8'), halfBot.path);
    if (!savedHalf.ok || !savedHalf.profile.bot || !savedHalf.profile.bot.connections.includes('cal-half')) {
      throw new Error('Closing sheet halfway must keep the bot and its connection');
    }
    const resumed = await resumeSecretaryFromConnections(halfBot.personaId, {
      root,
      personaDir,
      time: '08:30',
      sessionId: `chat-half-${ctx.seed}`,
      hasAiConnection: false,
      readSchedule,
    });
    if (!resumed.scheduleId || !resumed.card.today.length) {
      throw new Error('Resuming from connections tab must complete setup and produce first card');
    }
    editPersona(halfBot.personaId, { displayName: 'My Secretary' }, { dir: personaDir });

    await runRealPwaPath(ctx, join(ctx.universeRoot, `secretary-real-${ctx.seed}`), readSchedule);
    return { ok: true as const };
  } catch (error) {
    return { ok: false as const, reason: 'secretary-first-run contract', diff: String(error) };
  }
}

/** The final lap enters the real Bots and BotDetail pages and routes every setup press through the live REST dispatcher. */
async function runRealPwaPath(
  ctx: SimWorldScenarioContext,
  root: string,
  readSchedule: (input: { botId: string; connection: string; from: string; to: string; timeZone: string }) => Promise<unknown>,
): Promise<void> {
  const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
  const previousState = process.env.ELANOUS_STATE_DIR;
  const previousSessionRoot = process.env.ELANOUS_SESSION_ROOT;
  const previousPersonas = process.env.ELANOUS_PERSONAS_DIR;
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  let tree: any;
  let resetConfig: (() => void) | undefined;
  let resetRegistry: (() => void) | undefined;
  let assigned = '';
  try {
    const { setElanousConfigDir, resetElanousConfigDir } = await import('../../../elanous-config-dir.js');
    const { reloadGlobalPersonaRegistry, _resetGlobalPersonaRegistryForTest } = await import('../../../persona/global-registry.js');
    const { dispatchPersonaRoute } = await import('../../../nexus/api/personas.js');
    const { dispatchBotControl } = await import('../../../nexus/api/bot-control.js');
    const { dispatchSecretaryFirstRun } = await import('../../../nexus/api/secretary-first-run.js');
    const { listSessions } = await import('../../../session/index.js');
    const { NexusProvider } = await import('../../../../apps/pwa/src/nexus/hooks/use-nexus-context.js');
    const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider.js');
    const { default: BotsPage } = await import('../../../../apps/pwa/src/app/bots/page.js');
    const { BotDetail } = await import('../../../../apps/pwa/src/app/bots/detail/BotDetail.js');
    const { create, act } = requirePwa('react-test-renderer');
    const { createElement } = requirePwa('react');
    const { AppRouterContext } = requirePwa('next/dist/shared/lib/app-router-context.shared-runtime');
    setElanousConfigDir(root); resetConfig = resetElanousConfigDir;
    process.env.ELANOUS_STATE_DIR = root;
    process.env.ELANOUS_SESSION_ROOT = join(root, 'sessions');
    process.env.ELANOUS_PERSONAS_DIR = join(root, 'personas');
    await reloadGlobalPersonaRegistry(process.env.ELANOUS_PERSONAS_DIR);
    resetRegistry = _resetGlobalPersonaRegistryForTest;
    (globalThis as Record<string, unknown>).window = { location: { assign: (path: string) => { assigned = path; } } };

    const json = async (response: Response | null) => {
      if (!response?.ok) throw new Error(`HTTP ${response?.status ?? 'no answer'}`);
      return response.json();
    };
    const personaApi = async (method: string, path: string, body?: unknown) => json(await dispatchPersonaRoute(new Request(`http://local${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), path));
    const botControlApi = async (action?: 'stop' | 'start') => json(await dispatchBotControl(new Request('http://local/v1/bots/control', action ? { method: 'POST', body: JSON.stringify({ action }) } : {}), '/v1/bots/control'));
    const secretaryApi = async (path: string, body: unknown, actionRead = false) => json(await dispatchSecretaryFirstRun(new Request(`http://local${path}`, { method: actionRead ? 'GET' : 'POST', ...(actionRead ? {} : { body: JSON.stringify(body) }) }), path, { readSchedule: readSchedule as never }));
    const client: any = {
      getBotControl: () => botControlApi(), setBotControl: (action: 'stop' | 'start') => botControlApi(action),
      getPersonas: () => personaApi('GET', '/v1/personas'),
      createPersona: (body: unknown) => personaApi('POST', '/v1/personas', body),
      getBotMemory: async () => ({ notes: [] }),
      startSecretaryFirstRun: (botId: string) => secretaryApi(`/v1/secretary/${encodeURIComponent(botId)}`, { action: 'start', botId }),
      submitSecretaryCalendar: (botId: string, body: unknown) => secretaryApi(`/v1/secretary/${encodeURIComponent(botId)}`, { ...(body as object), action: 'calendar', botId }),
      submitSecretaryMorning: (botId: string, body: unknown) => secretaryApi(`/v1/secretary/${encodeURIComponent(botId)}`, { ...(body as object), action: 'morning', botId }),
      getSecretaryCard: (botId: string) => secretaryApi(`/v1/secretary/${encodeURIComponent(botId)}/card`, undefined, true),
      fetchJson: async (path: string) => {
        if (path.startsWith('/v1/secretary/')) return secretaryApi(path, undefined, true);
        const sessions = listSessions({ limit: 600 }).filter((row) => row.personaId === createdBotId);
        return { sessions: sessions.map((row) => ({ id: row.id, title: row.title, chatPersonaId: createdBotId, preview: 'Secretary card' })) };
      },
    };
    let createdBotId = '';
    await act(async () => { tree = create(createElement(NexusProvider, { client }, createElement(BotsPage))); });
    const secretaryButton = tree.root.findAllByType('button').find((button: any) => button.findAllByType('strong').some((node: any) => node.children.join('') === 'Secretary'));
    if (!secretaryButton) throw new Error('real Bots page did not render Secretary starter');
    await act(async () => { secretaryButton.props.onClick(); });
    await act(async () => { tree.root.findAllByType('button').find((button: any) => button.props.children === 'Create')!.props.onClick(); });
    const personas = await personaApi('GET', '/v1/personas') as { personas: Array<{ personaId: string; bot?: unknown }> };
    createdBotId = personas.personas.find((persona) => persona.bot)?.personaId ?? '';
    if (!createdBotId || !assigned.includes(`/app/bots/detail/?id=${encodeURIComponent(createdBotId)}&secretary=1`)) throw new Error('Secretary creation did not open the first-run sheet');
    await act(async () => tree.unmount()); tree = null;

    const daemon = { client, setSessionId: () => {} };
    const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
    await act(async () => { tree = create(createElement(AppRouterContext.Provider, { value: router }, createElement(NexusProvider, { client }, createElement(DaemonContext.Provider, { value: daemon }, createElement(BotDetail, { id: createdBotId, autoSetup: true }))))); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); // not-policy: flush React effects in the scene renderer
    const address = 'https://calendar.example.test/member-private.ics';
    const addressInput = tree.root.findByProps({ 'data-el': 'secretary.calendarAddress' });
    await act(async () => { addressInput.props.onChange({ target: { value: address } }); });
    await act(async () => { tree.root.findByProps({ 'data-el': 'secretary.connect' }).props.onClick(); });
    await act(async () => { tree.root.findByProps({ 'data-el': 'secretary.start' }).props.onClick(); });
    if (tree.root.findAllByProps({ 'data-el': 'secretary.toggleTomorrow' }).length) {
      await act(async () => { tree.root.findByProps({ 'data-el': 'secretary.toggleTomorrow' }).props.onClick(); });
    }
    const rendered = JSON.stringify(tree.toJSON());
    if (!rendered.includes('Standup') || !rendered.includes('Planning') || !rendered.includes('Connect an AI')) throw new Error('real bot chat did not show the first secretary card');
    const { getSecretAsync } = await import('../../../nexus/config/secrets/index.js');
    const secret = await getSecretAsync(`secretary-calendar:${createdBotId}`);
    if (secret !== address) throw new Error('calendar address was not stored in the vault');
    const { readFileSync } = await import('node:fs');
    const personaText = readFileSync(join(root, 'personas', `${createdBotId}.yaml`), 'utf8');
    if (personaText.includes(address) || rendered.includes(address)) throw new Error('calendar address leaked into persona or chat');
    await act(async () => { tree.root.findAllByType('button').find((button: any) => button.props.children === 'Connections')!.props.onClick(); });
    await act(async () => { tree.root.findAllByType('button').find((button: any) => button.props.children === 'Set up secretary')!.props.onClick(); });
    if (!tree.root.findByProps({ 'data-el': 'secretary.firstRunSheet' })) throw new Error('secretary sheet could not be reopened from the bot page');
    const badSheet = await secretaryApi(`/v1/secretary/${encodeURIComponent(createdBotId)}`, { action: 'start', botId: createdBotId });
    const badPath = `/v1/secretary/${encodeURIComponent(createdBotId)}`;
    const badResponse = await dispatchSecretaryFirstRun(new Request(`http://local${badPath}`, { method: 'POST', body: JSON.stringify({ action: 'calendar', botId: createdBotId, sheet: badSheet.sheet, choice: 'address', address: 'https://calendar.example.test/not-a-calendar.ics' }) }), badPath, { readSchedule: async () => ({ ok: false as const, reason: 'not-a-calendar' as const }) });
    if (!badResponse || badResponse.status !== 400 || (await badResponse.text()).includes('not-a-calendar.ics')) throw new Error('invalid calendar address was not rejected without echoing it');
    const later = await personaApi('POST', '/v1/personas', { preset: 'secretary', name: 'Secretary Later' }) as { persona: { personaId: string } };
    const laterPath = `/v1/secretary/${encodeURIComponent(later.persona.personaId)}`;
    const laterSheet = await secretaryApi(laterPath, { action: 'start', botId: later.persona.personaId });
    const laterStep2 = await secretaryApi(laterPath, { action: 'calendar', botId: later.persona.personaId, sheet: laterSheet.sheet, choice: 'later' });
    const laterCard = await secretaryApi(laterPath, { action: 'morning', botId: later.persona.personaId, sheet: laterStep2.sheet, time: null, weekends: false, hasAiConnection: false });
    if (laterCard.card.errorReason !== 'not-connected') throw new Error('later calendar choice did not leave a missing-calendar card');
    ctx.recorder.event('pwa.BOTS-HOME-AND-SECRETARY-TOGETHER', { botsPage: true, realServerFunctions: true, cardInBotChat: true, vaultOnlyAddress: true });
  } finally {
    if (tree) { const { act } = requirePwa('react-test-renderer'); await act(async () => tree.unmount()); }
    resetRegistry?.(); resetConfig?.();
    if (previousState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previousState;
    if (previousSessionRoot === undefined) delete process.env.ELANOUS_SESSION_ROOT; else process.env.ELANOUS_SESSION_ROOT = previousSessionRoot;
    if (previousPersonas === undefined) delete process.env.ELANOUS_PERSONAS_DIR; else process.env.ELANOUS_PERSONAS_DIR = previousPersonas;
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow); else Reflect.deleteProperty(globalThis, 'window');
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'BOTS-HOME-AND-SECRETARY-TOGETHER', title: 'Bots home makes a secretary and shows its first card', run },
  { id: 'SECRETARY-FIRST-RUN-TWO-QUESTIONS', title: 'Secretary first run in two questions', run },
];
