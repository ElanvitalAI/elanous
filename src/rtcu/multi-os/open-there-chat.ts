// WINMAC-DOUBTFUL-FILE-ASKED-IN-CHAT — chat's explicit "open it over there" door.
// This module deliberately has no Mac viewer.  The only file bytes it accepts are
// returned by the isolated Windows reader after its network and snapshot checks.

export type ChatAttachment = {
  readonly path: string;
  readonly filename: string;
  readonly bytes?: number;
  readonly sha256?: string;
};

export type ChatFileKind = 'txt' | 'csv' | 'png' | 'jpg' | 'pdf';
export type ChatRead = {
  readonly text: string;
  readonly picture: string | null;
  readonly detectedType: string;
  readonly nameAgrees: boolean | null;
  readonly links: readonly string[];
};

export type OpenThereChatCard = {
  readonly kind: 'open-there-chat-card';
  readonly status: 'confirmation' | 'done' | 'needs-human' | 'not-opened';
  readonly filename: string;
  readonly message: string;
  readonly clone: 'offline disposable Windows clone' | 'unexamined';
  readonly result?: ChatRead;
  readonly restored?: boolean;
};

export type OpenThereChatPorts = {
  /** Selects an owned disposable clone and must not return the Mac. */
  readonly clone: () => Promise<{ readonly id: string; readonly name: string }>;
  /** The implementation must read this from the clone, not from the host. */
  readonly networkOff: (clone: string) => Promise<boolean | null>;
  readonly copyIn: (clone: string, file: ChatAttachment) => Promise<void>;
  /** A non-executing viewer selected by the implementation for the file kind. */
  readonly read: (clone: string, kind: ChatFileKind) => Promise<ChatRead>;
  readonly restore: (clone: string) => Promise<boolean>;
};

const kinds: Readonly<Record<string, ChatFileKind>> = {
  '.txt': 'txt', '.csv': 'csv', '.png': 'png', '.jpg': 'jpg', '.jpeg': 'jpg', '.pdf': 'pdf',
};
const office = /\.(?:doc|docm|docx|xls|xlsm|xlsx|ppt|pptm|pptx)$/iu;
const linkPattern = /https?:\/\/[^\s<>"'\])}]+/giu;

// A failed or in-flight restoration must never lead to another transfer in this process.
// An operator must inspect the clone before restarting the service.
const unavailableClones = new Set<string>();

export function openThereRequest(say: string): boolean {
  return /open\s+it\s+over\s+there|거기서\s*열어\s*봐/iu.test(say);
}

export function chatFileKind(filename: string): ChatFileKind | null {
  const ext = filename.slice(filename.lastIndexOf('.')).toLowerCase();
  return kinds[ext] ?? null;
}

export function chatFileRefusal(filename: string): string | null {
  if (office.test(filename)) return 'Office files are unsupported because they can run code.';
  return chatFileKind(filename) ? null : 'This file type is unsupported; it was not opened.';
}

/** The first card is made before clone selection or file transfer. */
export function prepareOpenThereChat(file: ChatAttachment): OpenThereChatCard {
  const refusal = chatFileRefusal(file.filename);
  if (refusal) return { kind: 'open-there-chat-card', status: 'not-opened', filename: file.filename, message: refusal, clone: 'unexamined' };
  return {
    kind: 'open-there-chat-card', status: 'confirmation', filename: file.filename,
    message: `${file.filename} will be viewed in an offline, disposable Windows clone and put back afterwards.`,
    clone: 'offline disposable Windows clone',
  };
}

function withLinks(read: ChatRead): ChatRead {
  const links = [...new Set(read.links.length ? read.links : (read.text.match(linkPattern) ?? []))];
  return { ...read, text: read.text.slice(0, 20_000), links };
}

function measuredPicture(kind: ChatFileKind, value: string | null): boolean {
  if ((kind !== 'png' && kind !== 'jpg') || typeof value !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(value)) return false;
  const bytes = Buffer.from(value, 'base64');
  return kind === 'png'
    ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    : bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]));
}

/** One approval: network check, copy, non-executing viewer, then restore. */
export async function runOpenThereChat(file: ChatAttachment, ports: OpenThereChatPorts): Promise<OpenThereChatCard> {
  const first = prepareOpenThereChat(file);
  if (first.status !== 'confirmation') return first;
  const kind = chatFileKind(file.filename)!;
  let clone: { id: string; name: string } | undefined;
  let restored = false;
  try {
    clone = await ports.clone();
    if (!clone.id || unavailableClones.has(clone.id)) {
      return { ...first, status: 'needs-human', message: 'The clone is busy or its restoration was not confirmed; inspect it before reuse.' };
    }
    unavailableClones.add(clone.id);
    if (await ports.networkOff(clone.id) !== true) {
      return finalizeOpenThereChat({ ...first, status: 'not-opened', message: 'The clone network could not be confirmed off; the file was not opened.' }, await restoreClone());
    }
    await ports.copyIn(clone.id, file);
    const read = withLinks(await ports.read(clone.id, kind));
    if (read.detectedType === 'unexamined') {
      return finalizeOpenThereChat({ ...first, status: 'needs-human', message: 'The file type was unexamined; no result is claimed.' }, await restoreClone());
    }
    if ((kind === 'png' || kind === 'jpg') && !measuredPicture(kind, read.picture)) {
      return finalizeOpenThereChat({ ...first, status: 'needs-human', message: 'The clone did not return a measured picture; no result is claimed.' }, await restoreClone());
    }
    return finalizeOpenThereChat({ ...first, status: 'done', message: `Observed in ${clone.name}; no conclusion was made.`, result: read }, await restoreClone());
  } catch {
    return finalizeOpenThereChat({ ...first, status: 'needs-human', message: 'The clone could not read the file; no result is claimed.' }, await restoreClone());
  }
  async function restoreClone(): Promise<boolean> {
    if (!clone) return true;
    if (restored) return true;
    try { restored = await ports.restore(clone.id); } catch { restored = false; }
    if (restored) unavailableClones.delete(clone.id);
    return restored;
  }
}

/** Apply restore to a completed read without ever exposing a result from an un-restored clone. */
export function finalizeOpenThereChat(card: OpenThereChatCard, restored: boolean): OpenThereChatCard {
  if (!restored) return { ...card, status: 'needs-human', result: undefined, restored: false, message: 'The clone did not return to its snapshot; do not use it again.' };
  return { ...card, restored: true };
}
