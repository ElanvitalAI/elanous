// The shapes alone: the web screens read this file, and must not pull the schedules and the bots' store into their type check.
export type CalendarReadReason = 'not-allowed' | 'unreachable' | 'too-large' | 'empty' | 'not-a-calendar' | 'not-connected';

export interface CalendarEvent {
  id: string;
  title: string;
  start: string;
  end: string;
  location?: string;
  /** The address of its video meeting, when a known service has one. */
  url?: string;
  joinUrl?: string;
  mapUrl?: string;
  day?: 'today' | 'tomorrow';
  wholeDay?: boolean;
}

export interface CalendarClash {
  time: string;
  titles: string[];
}

export interface CalendarFreeSlot {
  start: string;
  end: string;
}

export type ReadScheduleResult =
  | { ok: true; events: CalendarEvent[]; clashes: CalendarClash[]; free: CalendarFreeSlot[]; notice?: string }
  | { ok: false; reason: CalendarReadReason };

export type ReadScheduleFn = (input: {
  botId: string;
  connection: string;
  from: string;
  to: string;
  timeZone: string;
}) => Promise<ReadScheduleResult>;

export interface SecretaryFirstRunPolicy {
  defaultMorningTime: string;
  defaultWorkingHours: string;
  morningRetryCount: number;
  firstCardBudgetMs: number;
  maxCalendarAddressChars: number;
}

export interface SecretaryGuessedSettings {
  name: string;
  language: 'ko' | 'en';
  timeZone: string;
  workingHours: string;
}

export interface SecretaryFirstRunStep1 {
  step: 1;
  botId: string;
  question: 'Which calendar?';
  options: readonly ['address', 'file', 'later'];
  guessed: SecretaryGuessedSettings;
}

export interface SecretaryFirstRunStep2 {
  step: 2;
  botId: string;
  question: 'When in the morning?';
  defaultTime: string;
  connectionName: string | null;
  calendarChoice: 'address' | 'file' | 'later';
  guessed: SecretaryGuessedSettings;
}

export interface SecretaryCard {
  botId: string;
  scheduleId: string | null;
  morningTime: string | null;
  today: CalendarEvent[];
  tomorrow: CalendarEvent[];
  clashes: CalendarClash[];
  free: CalendarFreeSlot[];
  notice?: string;
  guessed: SecretaryGuessedSettings;
  aiOffer: { offered: true; label: string } | null;
  errorReason?: CalendarReadReason | string;
  actions?: string[];
}
