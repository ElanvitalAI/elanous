import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { changeChatClockJob, setChatClockJob } from '../domains/chat-clock.js';
import { nextRuns } from '../domains/next-runs.js';
import { openSchedulesDb } from '../domains/schedule-registry.js';
import { policiesDir } from '../kit/ops-values/reader.js';
import { resolveStatePersonaDir } from '../persona/global-registry.js';
import { parsePersonaYaml } from '../persona/loader.js';
import { editPersona } from '../persona/presets.js';

import type { ReadScheduleResult, ReadScheduleFn, SecretaryFirstRunPolicy, SecretaryGuessedSettings, SecretaryFirstRunStep1, SecretaryFirstRunStep2, SecretaryCard } from './first-run-types.js';

export type { CalendarReadReason, CalendarEvent, CalendarClash, CalendarFreeSlot, ReadScheduleResult, ReadScheduleFn, SecretaryFirstRunPolicy, SecretaryGuessedSettings, SecretaryFirstRunStep1, SecretaryFirstRunStep2, SecretaryCard } from './first-run-types.js';

export const SECRETARY_MORNING_PREFIX = 'secretary-morning:';

interface MorningConfig {
  botId: string;
  connection: string | null;
  timeZone: string;
  morningTime: string;
  guessed: SecretaryGuessedSettings;
}

export function secretaryFirstRunPolicy(): SecretaryFirstRunPolicy {
  const raw = parse(readFileSync(join(policiesDir(), 'bot-memory.yaml'), 'utf8')) as {
    secretaryFirstRun?: Partial<SecretaryFirstRunPolicy>;
  };
  const p = raw.secretaryFirstRun;
  if (
    !p ||
    typeof p.defaultMorningTime !== 'string' ||
    typeof p.defaultWorkingHours !== 'string' ||
    !Number.isInteger(p.morningRetryCount) ||
    p.morningRetryCount! < 0 ||
    !Number.isSafeInteger(p.firstCardBudgetMs) ||
    p.firstCardBudgetMs! <= 0 ||
    !Number.isSafeInteger(p.maxCalendarAddressChars) ||
    p.maxCalendarAddressChars! <= 0
  ) {
    throw new Error('Invalid secretaryFirstRun policy');
  }
  return p as SecretaryFirstRunPolicy;
}

/** Guess name, language, time zone and working hours from the member's environment. */
export function guessSecretaryDefaults(opts: {
  name?: string;
  locale?: string;
  timeZone?: string;
}): SecretaryGuessedSettings {
  const p = secretaryFirstRunPolicy();
  const locale = opts.locale ?? (typeof navigator !== 'undefined' ? navigator.language : 'en-US');
  const language: 'ko' | 'en' = /^ko\b/i.test(locale) ? 'ko' : 'en';
  const timeZone = opts.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC';
  const name = opts.name?.trim() || (language === 'ko' ? '비서' : 'Secretary');
  return { name, language, timeZone, workingHours: p.defaultWorkingHours };
}

/** Start the two-question first-run sheet after creating the secretary bot. */
export function startSecretaryFirstRun(opts: {
  botId: string;
  name?: string;
  locale?: string;
  timeZone?: string;
}): SecretaryFirstRunStep1 {
  return {
    step: 1,
    botId: opts.botId,
    question: 'Which calendar?',
    options: ['address', 'file', 'later'],
    guessed: guessSecretaryDefaults(opts),
  };
}

async function resolveReadSchedule(override?: ReadScheduleFn): Promise<ReadScheduleFn> {
  if (override) return override;
  const modPath = '../connections/calendar-port.js';
  const mod = (await import(/* @vite-ignore */ modPath)) as { readSchedule?: ReadScheduleFn };
  if (typeof mod.readSchedule !== 'function') throw new Error('Calendar connection port is unavailable');
  return mod.readSchedule;
}

function addBotConnection(botId: string, connectionName: string, personaDir?: string): void {
  const dir = personaDir ?? resolveStatePersonaDir();
  const filePath = join(dir, `${botId}.yaml`);
  const parsed = parsePersonaYaml(readFileSync(filePath, 'utf8'), filePath);
  if (!parsed.ok) throw new Error(`Invalid bot persona: ${parsed.error.message}`);
  const bot = parsed.profile.bot ?? { memory: true, connections: [], automations: [], callableBy: 'me' as const };
  const connections = bot.connections.includes(connectionName)
    ? bot.connections
    : [...bot.connections, connectionName];
  editPersona(botId, { bot: { ...bot, connections } }, { dir });
}

function addBotAutomation(botId: string, scheduleId: string, personaDir?: string): void {
  const dir = personaDir ?? resolveStatePersonaDir();
  const filePath = join(dir, `${botId}.yaml`);
  const parsed = parsePersonaYaml(readFileSync(filePath, 'utf8'), filePath);
  if (!parsed.ok) return;
  const bot = parsed.profile.bot ?? { memory: true, connections: [], automations: [], callableBy: 'me' as const };
  const automations = bot.automations.includes(scheduleId)
    ? bot.automations
    : [...bot.automations, scheduleId];
  editPersona(botId, { bot: { ...bot, automations } }, { dir });
}

/** Handle step 1 ("Which calendar?") and advance to step 2 ("When in the morning?"). */
export async function submitSecretaryCalendarStep(
  sheet: SecretaryFirstRunStep1,
  input: {
    choice: 'address' | 'file' | 'later';
    connectionName?: string;
    address?: string;
    fileContent?: string;
    personaDir?: string;
    readSchedule?: ReadScheduleFn;
  },
): Promise<SecretaryFirstRunStep2> {
  const p = secretaryFirstRunPolicy();
  let connectionName: string | null = null;
  if (input.choice === 'address') {
    const addr = input.address?.trim() ?? '';
    if (!addr || addr.length > p.maxCalendarAddressChars) throw new Error('Valid calendar address is required');
    connectionName = input.connectionName?.trim() || 'calendar-address';
    if (input.readSchedule) {
      const check = await input.readSchedule({
        botId: sheet.botId,
        connection: connectionName,
        from: new Date().toISOString(),
        to: new Date(Date.now() + 2 * 86_400_000).toISOString(),
        timeZone: sheet.guessed.timeZone,
      });
      if (!check.ok) throw new Error(`Calendar could not be read: ${check.reason}`);
    }
    addBotConnection(sheet.botId, connectionName, input.personaDir);
  } else if (input.choice === 'file') {
    if (!input.fileContent?.trim()) throw new Error('Calendar file is empty');
    connectionName = input.connectionName?.trim() || 'calendar-file';
    addBotConnection(sheet.botId, connectionName, input.personaDir);
  }
  return {
    step: 2,
    botId: sheet.botId,
    question: 'When in the morning?',
    defaultTime: p.defaultMorningTime,
    connectionName,
    calendarChoice: input.choice,
    guessed: sheet.guessed,
  };
}

function toMorningCron(time: string, weekends: boolean): string {
  const match = /^(\d{2}):(\d{2})$/.exec(time.trim());
  if (!match) throw new Error('Invalid morning time (expected HH:MM)');
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) throw new Error('Invalid morning time');
  return `${minute} ${hour} * * ${weekends ? '*' : '1-5'}`;
}

function buildScheduleCard(
  botId: string,
  scheduleId: string | null,
  morningTime: string | null,
  guessed: SecretaryGuessedSettings,
  hasAiConnection: boolean,
  reading: ReadScheduleResult,
): SecretaryCard {
  const aiOffer = hasAiConnection ? null : { offered: true as const, label: 'Connect AI' };
  if (!reading.ok) {
    return {
      botId,
      scheduleId,
      morningTime,
      today: [],
      tomorrow: [],
      clashes: [],
      free: [],
      guessed,
      aiOffer,
      errorReason: reading.reason,
      actions: ['retry', 'connections'],
    };
  }
  const today = reading.events.filter((e) => e.day !== 'tomorrow');
  const tomorrow = reading.events.filter((e) => e.day === 'tomorrow');
  return {
    botId,
    scheduleId,
    morningTime,
    today,
    tomorrow,
    clashes: reading.clashes,
    free: reading.free,
    ...(reading.notice ? { notice: reading.notice } : {}),
    guessed,
    aiOffer,
  };
}

async function readWithRetry(
  readFn: ReadScheduleFn,
  input: { botId: string; connection: string; from: string; to: string; timeZone: string },
  retries: number,
): Promise<ReadScheduleResult> {
  let last: ReadScheduleResult = { ok: false, reason: 'unreachable' };
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      last = await readFn(input);
      if (last.ok) return last;
    } catch {
      last = { ok: false, reason: 'unreachable' };
    }
  }
  return last;
}

/** Handle step 2 ("When in the morning?"), register the morning schedule row, and build the first card. */
export async function submitSecretaryMorningStep(
  sheet: SecretaryFirstRunStep2,
  input: {
    time?: string | null;
    weekends?: boolean;
    root: string;
    personaDir?: string;
    sessionId?: string;
    hasAiConnection: boolean;
    readSchedule?: ReadScheduleFn;
  },
): Promise<{ scheduleId: string | null; card: SecretaryCard }> {
  const p = secretaryFirstRunPolicy();
  const chosenTime = input.time === null ? null : (input.time ?? sheet.defaultTime);
  let scheduleId: string | null = null;

  if (chosenTime !== null) {
    const cron = toMorningCron(chosenTime, Boolean(input.weekends));
    if (!nextRuns(cron, new Date(), 1, { timeZone: sheet.guessed.timeZone }).length) {
      throw new Error('Invalid morning schedule');
    }
    const db = openSchedulesDb(join(input.root, 'schedules.db'));
    try {
      const automationId = `secretary-${sheet.botId}-${randomUUID().slice(0, 8)}`;
      const cfg: MorningConfig = {
        botId: sheet.botId,
        connection: sheet.connectionName,
        timeZone: sheet.guessed.timeZone,
        morningTime: chosenTime,
        guessed: sheet.guessed,
      };
      scheduleId = setChatClockJob(db, {
        automationId,
        title: `Secretary morning (${sheet.botId})`,
        prompt: SECRETARY_MORNING_PREFIX + JSON.stringify(cfg),
        rule: cron,
        timezone: sheet.guessed.timeZone,
        session_id: input.sessionId ?? null,
      });
    } finally {
      db.close();
    }
    addBotAutomation(sheet.botId, scheduleId, input.personaDir);
  }

  let reading: ReadScheduleResult = sheet.connectionName
    ? { ok: true, events: [], clashes: [], free: [] }
    : { ok: false, reason: 'not-connected' };
  if (sheet.connectionName) {
    const readFn = await resolveReadSchedule(input.readSchedule);
    const now = new Date();
    reading = await readWithRetry(
      readFn,
      {
        botId: sheet.botId,
        connection: sheet.connectionName,
        from: now.toISOString(),
        to: new Date(now.getTime() + 2 * 86_400_000).toISOString(),
        timeZone: sheet.guessed.timeZone,
      },
      p.morningRetryCount,
    );
  }

  return {
    scheduleId,
    card: buildScheduleCard(sheet.botId, scheduleId, chosenTime, sheet.guessed, input.hasAiConnection, reading),
  };
}

/** Closing the sheet halfway keeps the bot and any added connection without throwing. */
export function closeSecretaryFirstRunHalfway(
  _sheet: SecretaryFirstRunStep1 | SecretaryFirstRunStep2,
  _opts: { root: string },
): { keptBot: true } {
  return { keptBot: true };
}

/** Resume secretary setup from the Connections tab using the bot's saved connections. */
export async function resumeSecretaryFromConnections(
  botId: string,
  input: {
    root: string;
    personaDir?: string;
    time?: string;
    weekends?: boolean;
    sessionId?: string;
    hasAiConnection: boolean;
    readSchedule?: ReadScheduleFn;
  },
): Promise<{ scheduleId: string | null; card: SecretaryCard }> {
  const dir = input.personaDir ?? resolveStatePersonaDir();
  const filePath = join(dir, `${botId}.yaml`);
  const parsed = parsePersonaYaml(readFileSync(filePath, 'utf8'), filePath);
  if (!parsed.ok) throw new Error(`Bot not found or invalid: ${botId}`);
  const connectionName = parsed.profile.bot?.connections[0] ?? null;
  const step2: SecretaryFirstRunStep2 = {
    step: 2,
    botId,
    question: 'When in the morning?',
    defaultTime: secretaryFirstRunPolicy().defaultMorningTime,
    connectionName,
    calendarChoice: connectionName ? 'address' : 'later',
    guessed: guessSecretaryDefaults({ name: parsed.profile.displayName }),
  };
  return submitSecretaryMorningStep(step2, input);
}

/** Update guessed defaults shown in one line under the card. */
export function updateSecretaryGuessedSettings(
  card: SecretaryCard,
  patch: Partial<SecretaryGuessedSettings>,
): SecretaryCard {
  return {
    ...card,
    guessed: { ...card.guessed, ...patch },
  };
}

/** Build a mailto draft URL for the person's own mail program; nothing is sent. */
export function buildSecretaryMailDraft(input: {
  to: string;
  subject: string;
  body: string;
}): { mailtoUrl: string; sent: false } {
  const params = new URLSearchParams({ subject: input.subject, body: input.body });
  const recipient = input.to.trim().replace(/[\r\n?#]/g, '');
  return {
    mailtoUrl: `mailto:${recipient}?${params.toString()}`,
    sent: false,
  };
}

/** Wake the morning secretary card on schedule, retrying once on calendar read failure. */
export async function wakeSecretaryMorning(
  scheduleId: string,
  due: string,
  deps: {
    root: string;
    personaDir?: string;
    claimed?: boolean;
    hasAiConnection?: boolean;
    readSchedule?: ReadScheduleFn;
    emitCard: (card: SecretaryCard) => Promise<void>;
  },
): Promise<void> {
  if (!Number.isFinite(Date.parse(due))) throw new Error('Invalid due time');
  const db = openSchedulesDb(join(deps.root, 'schedules.db'));
  let cfg: MorningConfig;
  try {
    const row = db
      .query(
        `SELECT c.prompt FROM chat_clock c JOIN schedule_registry r ON r.id=c.id
         WHERE c.id=? AND r.enabled=1 AND r.run_via='chat-clock'`,
      )
      .get(scheduleId) as { prompt: string } | null;
    if (!row || !row.prompt.startsWith(SECRETARY_MORNING_PREFIX)) return;
    cfg = JSON.parse(row.prompt.slice(SECRETARY_MORNING_PREFIX.length)) as MorningConfig;
    const stamp = new Date(due).toISOString();
    if (
      !deps.claimed &&
      !db.run(
        `UPDATE chat_clock SET last_due=? WHERE id=? AND (last_due IS NULL OR last_due < ?)
         AND EXISTS (SELECT 1 FROM schedule_registry r WHERE r.id=chat_clock.id AND r.enabled=1)`,
        [stamp, scheduleId, stamp],
      ).changes
    ) {
      return;
    }
  } finally {
    db.close();
  }

  const p = secretaryFirstRunPolicy();
  let reading: ReadScheduleResult = cfg.connection
    ? { ok: true, events: [], clashes: [], free: [] }
    : { ok: false, reason: 'not-connected' };
  if (cfg.connection) {
    const readFn = await resolveReadSchedule(deps.readSchedule);
    const dueDate = new Date(due);
    reading = await readWithRetry(
      readFn,
      {
        botId: cfg.botId,
        connection: cfg.connection,
        from: dueDate.toISOString(),
        to: new Date(dueDate.getTime() + 2 * 86_400_000).toISOString(),
        timeZone: cfg.timeZone,
      },
      p.morningRetryCount,
    );
  }
  const card = buildScheduleCard(
    cfg.botId,
    scheduleId,
    cfg.morningTime,
    cfg.guessed,
    deps.hasAiConnection ?? true,
    reading,
  );
  await deps.emitCard(card);
}

/** Switch off the secretary morning card in schedule_registry. */
export async function stopSecretaryMorning(scheduleId: string, deps: { root: string }): Promise<void> {
  const db = openSchedulesDb(join(deps.root, 'schedules.db'));
  try {
    changeChatClockJob(db, scheduleId, 'disable');
  } finally {
    db.close();
  }
}
