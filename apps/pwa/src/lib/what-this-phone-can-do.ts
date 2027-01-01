'use client';

// WHAT-THIS-PHONE-CAN-DO — «What this phone can do»: one page that is true for this phone and this computer.
import type { DaemonClient } from './daemon-client';
import { inPhoneApp, phoneSigns } from './phone-finger';
import { whereAsked } from './finger-needed';
import { NotReached, PARTS, readQuick, type CopiedSays, type Part, type QuickRead } from './quick-client';

export type NoticeState = 'granted' | 'denied' | 'default' | 'unsupported';

export interface PhoneFacts {
  readonly onPhone: boolean;
  readonly inApp: boolean;
  readonly canSignFinger: boolean;
  readonly canApproveIrreversible: boolean;
  readonly canShare: boolean;
  readonly canCopy: boolean;
  readonly canPaste: boolean;
  readonly notice: NoticeState;
}

export interface PartFact {
  readonly state: 'ready' | 'failed' | 'gone';
  readonly count: number;
}

export interface ComputerFacts {
  readonly reached: boolean;
  readonly parts: Readonly<Record<Part, PartFact>>;
  readonly scripts: number;
  readonly ownCalls: number;
  readonly collects: boolean | null;
  readonly copiedSays: CopiedSays | null;
  readonly copiedError?: string;
}

export interface WhatRow {
  readonly id: string;
  readonly group: 'phone' | 'computer';
  readonly can: boolean;
  readonly title: string;
  readonly detail: string;
  readonly values?: Readonly<Record<string, string | number>>;
}

export interface PhoneEnvProbe {
  readonly onPhone: boolean;
  readonly inApp: boolean;
  readonly canSignFinger: boolean;
  readonly hasShareApi: boolean;
  readonly hasClipboardWrite: boolean;
  readonly hasClipboardRead: boolean;
  readonly notice: NoticeState;
}

function defaultPhoneProbe(): PhoneEnvProbe {
  const nav = typeof navigator !== 'undefined' ? navigator : undefined;
  const onPhone = whereAsked().on === 'phone';
  const inApp = inPhoneApp();
  const canSignFinger = phoneSigns();
  const hasShareApi = typeof (nav as { share?: unknown } | undefined)?.share === 'function';
  const clip = (nav as { clipboard?: { writeText?: unknown; readText?: unknown } } | undefined)?.clipboard;
  const hasClipboardWrite = typeof clip?.writeText === 'function';
  const hasClipboardRead = typeof clip?.readText === 'function';
  const notif = typeof Notification !== 'undefined' ? Notification.permission : undefined;
  const notice: NoticeState = notif === 'granted' || notif === 'denied' || notif === 'default' ? notif : 'unsupported';
  return { onPhone, inApp, canSignFinger, hasShareApi, hasClipboardWrite, hasClipboardRead, notice };
}

export function readPhoneFacts(probe: PhoneEnvProbe = defaultPhoneProbe()): PhoneFacts {
  return {
    onPhone: probe.onPhone,
    inApp: probe.inApp,
    canSignFinger: probe.canSignFinger,
    canApproveIrreversible: !probe.onPhone || probe.canSignFinger,
    canShare: probe.inApp || probe.hasShareApi,
    canCopy: probe.hasClipboardWrite,
    canPaste: probe.hasClipboardRead,
    notice: probe.notice,
  };
}

export function computerFactsFromRead(read: QuickRead): ComputerFacts {
  const parts = Object.fromEntries(
    PARTS.map((part) => {
      const state: PartFact['state'] = read.here.includes(part) ? 'ready' : read.failed.includes(part) ? 'failed' : 'gone';
      const count = read.things.filter((one) => one.part === part).length;
      return [part, { state, count }];
    }),
  ) as Record<Part, PartFact>;
  const actions = read.things.filter((one) => one.part === 'actions');
  return {
    reached: true,
    parts,
    scripts: actions.filter((one) => one.script).length,
    ownCalls: actions.filter((one) => one.ownCall).length,
    collects: read.collects,
    copiedSays: read.copiedSays ?? null,
    ...(read.copiedError ? { copiedError: read.copiedError } : {}),
  };
}

export async function readComputerFacts(client: DaemonClient, korean: boolean): Promise<ComputerFacts> {
  try {
    const read = await readQuick(client, korean);
    return computerFactsFromRead(read);
  } catch (cause) {
    if (cause instanceof NotReached) {
      const gone = { state: 'gone', count: 0 } as const;
      return {
        reached: false,
        parts: { actions: gone, texts: gone, links: gone, copied: gone },
        scripts: 0,
        ownCalls: 0,
        collects: null,
        copiedSays: null,
      };
    }
    throw cause;
  }
}

export function buildWhatRows(phone: PhoneFacts, computer: ComputerFacts): readonly WhatRow[] {
  const phoneRows: WhatRow[] = [
    {
      id: 'phone.where',
      group: 'phone',
      can: !phone.onPhone || phone.inApp,
      title: 'Where this page is open',
      detail: phone.inApp
        ? 'Opened inside the Elanous app.'
        : phone.onPhone
          ? 'Opened in a phone web browser. Some app-only features are not here.'
          : 'Opened on this computer.',
    },
    {
      id: 'phone.approve',
      group: 'phone',
      can: phone.canApproveIrreversible,
      title: 'Approving actions that cannot be undone',
      detail: !phone.onPhone
        ? 'This computer can approve them directly.'
        : phone.canSignFinger
          ? 'This phone can sign with your finger or code.'
          : 'Needs the Elanous app with finger check, or answer on the computer.',
    },
    {
      id: 'phone.share',
      group: 'phone',
      can: phone.canShare,
      title: 'Sending to another app',
      detail: phone.canShare
        ? 'Can hand off text and links to another app.'
        : 'Direct sharing is not available here; copying is used instead.',
    },
    {
      id: 'phone.clipboard',
      group: 'phone',
      can: phone.canCopy,
      title: 'Clipboard',
      detail: phone.canCopy && phone.canPaste
        ? 'Can copy and read text on this device.'
        : phone.canCopy
          ? 'Can copy text, but reading from clipboard is unavailable.'
          : 'Clipboard access is not available in this browser.',
    },
    {
      id: 'phone.notices',
      group: 'phone',
      can: phone.notice === 'granted',
      title: 'Notices',
      detail: phone.notice === 'granted'
        ? 'Notices are allowed on this device.'
        : phone.notice === 'denied'
          ? 'Notices are blocked in browser or device settings.'
          : phone.notice === 'default'
            ? 'Notices have not been turned on yet.'
            : 'This browser cannot show notices.',
    },
  ];

  if (!computer.reached) {
    return [
      ...phoneRows,
      {
        id: 'computer.connection',
        group: 'computer',
        can: false,
        title: 'Connection to this computer',
        detail: 'The computer cannot be reached.',
      },
    ];
  }

  const { actions, texts, links, copied } = computer.parts;
  const copiedCan = copied.state === 'ready' && computer.collects === true && !computer.copiedSays?.notYet && !computer.copiedSays?.cannotUse;
  const copiedDetail = copied.state === 'failed'
    ? 'Copied things could not be loaded from this computer.'
    : copied.state === 'gone'
      ? 'Copied things are not turned on on this computer.'
      : computer.copiedSays?.notYet
        ? 'Collecting what you copy does not work on this computer yet. A text you send from the phone is still kept.'
        : computer.copiedSays?.cannotUse
          ? 'This computer cannot tell which copies are marked as hidden, so what is copied on this computer is not kept.'
          : computer.collects === true
            ? 'Collecting copied texts from this computer ({count} kept).'
            : 'Collecting copied texts is turned off on this computer.';

  const computerRows: WhatRow[] = [
    {
      id: 'computer.connection',
      group: 'computer',
      can: true,
      title: 'Connection to this computer',
      detail: 'Connected to this computer.',
    },
    {
      id: 'computer.actions',
      group: 'computer',
      can: actions.state === 'ready',
      title: 'Actions and scripts',
      detail: actions.state === 'ready'
        ? (computer.scripts > 0 || computer.ownCalls > 0
            ? '{count} actions ready ({scripts} scripts, {calls} service calls).'
            : '{count} actions ready.')
        : actions.state === 'failed'
          ? 'Actions could not be loaded from this computer.'
          : 'Actions are not turned on on this computer.',
      ...(actions.state === 'ready' ? { values: { count: actions.count, scripts: computer.scripts, calls: computer.ownCalls } } : {}),
    },
    {
      id: 'computer.texts',
      group: 'computer',
      can: texts.state === 'ready',
      title: 'My texts',
      detail: texts.state === 'ready'
        ? '{count} saved texts on this computer.'
        : texts.state === 'failed'
          ? 'My texts could not be loaded from this computer.'
          : 'My texts are not turned on on this computer.',
      ...(texts.state === 'ready' ? { values: { count: texts.count } } : {}),
    },
    {
      id: 'computer.links',
      group: 'computer',
      can: links.state === 'ready',
      title: 'My links',
      detail: links.state === 'ready'
        ? '{count} saved links on this computer.'
        : links.state === 'failed'
          ? 'My links could not be loaded from this computer.'
          : 'My links are not turned on on this computer.',
      ...(links.state === 'ready' ? { values: { count: links.count } } : {}),
    },
    {
      id: 'computer.copied',
      group: 'computer',
      can: copiedCan,
      title: 'Copied things',
      detail: copiedDetail,
      ...(copiedCan ? { values: { count: copied.count } } : {}),
    },
  ];

  return [...phoneRows, ...computerRows];
}
