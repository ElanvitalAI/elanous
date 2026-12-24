// PR-SCREEN-PROOF — the developer studio worker's screen proof for a pull request
// (내부 문서 `STUDIOS` §6 «PR 의 화면 갈무리»).
//
// A pull request that changes a screen carries a picture of the changed screen:
// - the picture is taken from the commit of the pull request (a stale picture from another
//   commit is refused, not guessed), and
// - a picture with a login, a key or a person's data in it is never attached.

/** File shapes a screen is made of. */
const SCREEN_FILE = /\.(tsx|jsx|vue|svelte|css|scss|qml|html)$/i;
/** Tree areas that hold screens a member can see (app frontends and the view/ui folders). */
const SCREEN_AREA = /(^|\/)(apps?|screens?|views?|ui|panes?|components?|renderer|web|desktop)(\/|$)/i;
/** What the capture classifier may call out — a picture with any of these is not attached. */
const SENSITIVE_TAGS: ReadonlySet<string> = new Set([
  'login', 'login-form', 'key', 'password', 'passphrase', 'token', 'secret',
  'person', 'personal-data', 'private-data',
]);

/** True when a file list changes a screen the member can see. */
export function isScreenChange(files: readonly string[]): boolean {
  return files.some(file => SCREEN_FILE.test(file) && SCREEN_AREA.test(file));
}

/** The first screen file in the change, or null. */
export function firstScreenFile(files: readonly string[]): string | null {
  return files.find(file => SCREEN_FILE.test(file) && SCREEN_AREA.test(file)) ?? null;
}

export interface ScreenPicture {
  /** The commit the picture was taken at — must be the pull request's own commit. */
  fromCommit: string;
  /** Size of the picture in bytes. */
  bytes: number;
  /** What the capture classifier saw in the picture. */
  tags: readonly string[];
}

export interface ScreenPr {
  number: number;
  /** The pull request's own head commit. */
  head: string;
  files: readonly string[];
}

/** The capture device: takes a picture of the changed screen at exactly this commit. */
export interface CaptureDevice {
  captureAtCommit(commit: string): ScreenPicture | null;
}

export interface ScreenProof {
  pr: number;
  screen: string | null;
  attached: ScreenPicture | null;
  reason: string;
  /** The commits the worker asked the device to capture at. */
  askedAt: readonly string[];
}

/** Which of the picture's tags make it unattachable. */
export function sensitiveTags(picture: ScreenPicture): string[] {
  return picture.tags.filter(tag => SENSITIVE_TAGS.has(tag));
}

/**
 * Prove one pull request's screen change: ask the capture device at the pull request's own
 * commit, refuse a picture that is not from that commit, refuse a picture with a login, a key
 * or a person's data, and carry a picture only when all of that holds.
 */
export function screenProofForPr(pr: ScreenPr, device: CaptureDevice): ScreenProof {
  const screen = firstScreenFile(pr.files);
  if (screen === null) return { pr: pr.number, screen: null, attached: null, reason: 'no-screen-change', askedAt: [] };
  const askedAt: string[] = [pr.head];
  const picture = device.captureAtCommit(pr.head);
  if (picture === null) return { pr: pr.number, screen, attached: null, reason: 'capture-unavailable', askedAt };
  if (picture.fromCommit !== pr.head) return { pr: pr.number, screen, attached: null, reason: 'picture-not-from-pr-commit', askedAt };
  const sensitive = sensitiveTags(picture);
  if (sensitive.length > 0) return { pr: pr.number, screen, attached: null, reason: `sensitive:${sensitive.join(',')}`, askedAt };
  return { pr: pr.number, screen, attached: picture, reason: 'attached', askedAt };
}

/** The markdown a pull request body carries for its screen proof; null when there is none. */
export function screenProofMarkdown(proof: ScreenProof): string | null {
  if (proof.attached === null) return null;
  return `![screen proof of PR #${proof.pr}](${proof.attached.fromCommit}.png) — ${proof.attached.bytes} bytes, taken at ${proof.attached.fromCommit.slice(0, 12)} (${proof.screen})`;
}
