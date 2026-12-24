export type HumanWallKind = 'login' | '2fa' | 'payment' | 'handoff';

export interface BrowserState {
  readonly url?: string;
  readonly title?: string;
  readonly action?: string;
  readonly code?: string;
  /** The bridge puts the id of a waiting handoff beside `handoff`, not inside it. */
  readonly handoffId?: string;
  readonly uncertain?: boolean;
  readonly wall?: string;
  readonly passwordFields?: number;
  readonly otpFields?: number;
  readonly paymentFields?: number;
  /** false = measured, and the page shows no payment. */
  readonly payment?: boolean | { readonly required?: boolean; readonly reason?: string };
  readonly otpCode?: boolean | { readonly host?: string; readonly fromRelay?: boolean; readonly fromMessages?: boolean };
  readonly signIn?: {
    readonly needed?: boolean;
    readonly savedCredential?: boolean;
    readonly host?: string;
    readonly submitted?: boolean;
    readonly stillOnForm?: boolean;
    readonly card?: unknown;
  };
  readonly session?: { readonly passwordFields?: number };
  readonly handoff?: {
    readonly mode?: string;
    readonly reason?: string;
    readonly handoffId?: string;
    readonly prompt?: string;
    readonly note?: string;
  };
}

export interface HumanWall {
  readonly kind: HumanWallKind;
  readonly reason: string;
  readonly host?: string;
  readonly url?: string;
  readonly handoffId?: string;
  readonly canAutofill: boolean;
  readonly alreadyHandedOff: boolean;
  readonly prompt?: string;
}

export interface WallAutofillResult {
  readonly ok: boolean;
  readonly stillOnForm?: boolean;
  readonly reason?: string;
  readonly handoff?: { readonly mode?: string; readonly reason?: string; readonly handoffId?: string; readonly prompt?: string };
}

export interface WallHandoffResult {
  readonly ok: boolean;
  readonly handoffId?: string;
  readonly mode?: string;
  readonly reason?: string;
  readonly prompt?: string;
}

export interface WallPorts {
  readonly tryVaultAutofill?: (wall: HumanWall) => Promise<WallAutofillResult>;
  readonly handoffToHuman?: (wall: HumanWall) => Promise<WallHandoffResult>;
}

export interface PersonStepDescriptor {
  readonly kind: 'person';
  readonly wall: HumanWallKind;
  readonly reason: string;
  readonly action: 'desktop_browser_handoff';
  readonly resumeAction: 'desktop_browser_takeover';
}

export type WallResult =
  | {
      readonly outcome: 'continue';
      readonly reason: string;
      readonly autofillAttempted: true;
      readonly autofillSucceeded: true;
    }
  | {
      readonly outcome: 'needs-human';
      readonly reason: string;
      readonly autofillAttempted: boolean;
      readonly autofillSucceeded: false;
      readonly personStep: PersonStepDescriptor;
      readonly handoff: {
        readonly mode: 'handed-off';
        readonly reason: string;
        readonly handoffId?: string;
        readonly prompt?: string;
        /** The site only: an address can carry a token. */
        readonly host?: string;
      };
    };

const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

const hostFromUrl = (url?: string): string | undefined => {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    return parsed.hostname ? parsed.hostname.toLowerCase() : undefined;
  } catch {
    return undefined;
  }
};

const PAYMENT_URL_RE = /(?:^|\/)(?:checkout|payment|billing\/pay)(?:[/?#]|$)/i;
const TWO_FA_URL_RE = /(?:^|\/)(?:2fa|mfa|otp|two-factor|verify-code)(?:[/?#]|$)/i;
const LOGIN_URL_RE = /(?:^|\/)(?:login|signin|sign-in)(?:[/?#]|$)/i;

/** Detect whether a browser step hit a login, 2FA, payment, or active handoff wall. */
export function detectHumanWall(state: BrowserState): HumanWall | null {
  const handoff = obj(state.handoff);
  const signIn = obj(state.signIn);
  const session = obj(state.session);
  const paymentObj = obj(state.payment);
  const url = typeof state.url === 'string' && state.url ? state.url : undefined;
  const host = (typeof signIn.host === 'string' && signIn.host) || hostFromUrl(url);
  const handoffMode = typeof handoff.mode === 'string' ? handoff.mode : undefined;
  const handoffReason = typeof handoff.reason === 'string' ? handoff.reason : undefined;
  const handoffId = typeof handoff.handoffId === 'string' ? handoff.handoffId : typeof state.handoffId === 'string' ? state.handoffId : undefined;
  const prompt = typeof handoff.prompt === 'string' ? handoff.prompt : undefined;
  const alreadyHandedOff = handoffMode === 'handed-off';

  const isPayment =
    state.payment === true ||
    paymentObj.required === true ||
    handoffReason === 'payment' ||
    state.wall === 'payment' ||
    (typeof state.paymentFields === 'number' && state.paymentFields > 0) ||
    // false = the browser measured the page and saw no payment on it; then the address alone does not stop.
    (state.payment !== false && url !== undefined && PAYMENT_URL_RE.test(url));

  if (isPayment) {
    const reason =
      typeof paymentObj.reason === 'string' && paymentObj.reason
        ? paymentObj.reason
        : handoffReason === 'payment'
          ? 'payment'
          : 'Payment page requires human confirmation';
    return { kind: 'payment', reason, host, url, handoffId, canAutofill: false, alreadyHandedOff, prompt };
  }

  const is2fa =
    handoffReason === '2fa' ||
    handoffReason === 'passkey' ||
    handoffReason === 'push' ||
    state.wall === '2fa' ||
    (state.otpCode !== undefined && state.otpCode !== false) ||
    (typeof state.otpFields === 'number' && state.otpFields > 0) ||
    (url !== undefined && TWO_FA_URL_RE.test(url));

  if (is2fa) {
    const reason = handoffReason && ['2fa', 'passkey', 'push'].includes(handoffReason)
      ? handoffReason
      : '2FA verification requires human action';
    return { kind: '2fa', reason, host, url, handoffId, canAutofill: false, alreadyHandedOff, prompt };
  }

  const isLogin =
    handoffReason === 'login' ||
    state.wall === 'login' ||
    signIn.savedCredential === true ||
    signIn.needed === true ||
    (typeof state.passwordFields === 'number' && state.passwordFields > 0) ||
    (typeof session.passwordFields === 'number' && session.passwordFields > 0) ||
    state.code === 'consent-required' ||
    (url !== undefined && LOGIN_URL_RE.test(url));

  if (isLogin) {
    const canAutofill =
      !alreadyHandedOff &&
      signIn.submitted !== true &&
      state.code !== 'consent-required' &&
      (signIn.savedCredential === true || Boolean(host));
    const reason =
      state.code === 'consent-required'
        ? 'consent-required'
        : handoffReason === 'login'
          ? 'login'
          : 'Sign-in requires authentication';
    return { kind: 'login', reason, host, url, handoffId, canAutofill, alreadyHandedOff, prompt };
  }

  if (alreadyHandedOff || state.uncertain === true || state.code === 'takeover-required' || state.code === 'handed-off') {
    const reason = handoffReason ?? (state.uncertain ? 'uncertain-browser-state' : state.code ?? 'handoff');
    return { kind: 'handoff', reason, host, url, handoffId, canAutofill: false, alreadyHandedOff, prompt };
  }

  return null;
}

/** Resolve a detected wall: try consented vault autofill for login first; otherwise stop with needs-human. */
export async function resolveBrowserWall(wall: HumanWall, ports: WallPorts): Promise<WallResult> {
  let autofillAttempted = false;
  let failureReason = wall.reason;

  if (wall.kind === 'login' && wall.canAutofill && ports.tryVaultAutofill) {
    autofillAttempted = true;
    const fill = await ports.tryVaultAutofill(wall).catch(() => ({ ok: false, reason: 'vault-autofill-failed' } as WallAutofillResult));
    if (fill.ok && !fill.stillOnForm && fill.handoff?.mode !== 'handed-off') {
      return {
        outcome: 'continue',
        reason: 'vault-autofill-succeeded',
        autofillAttempted: true,
        autofillSucceeded: true,
      };
    }
    if (fill.reason) failureReason = fill.reason;
  }

  let handoffId = wall.handoffId;
  let prompt = wall.prompt;
  let handoffReason = wall.kind === 'handoff' ? wall.reason : wall.kind;

  if (!wall.alreadyHandedOff && ports.handoffToHuman) {
    const handed = await ports.handoffToHuman(wall).catch(() => ({ ok: false } as WallHandoffResult));
    if (handed.handoffId) handoffId = handed.handoffId;
    if (handed.prompt) prompt = handed.prompt;
    if (handed.reason) handoffReason = handed.reason;
  }

  return {
    outcome: 'needs-human',
    reason: failureReason,
    autofillAttempted,
    autofillSucceeded: false,
    personStep: {
      kind: 'person',
      wall: wall.kind,
      reason: failureReason,
      action: 'desktop_browser_handoff',
      resumeAction: 'desktop_browser_takeover',
    },
    handoff: {
      mode: 'handed-off',
      reason: handoffReason,
      ...(handoffId ? { handoffId } : {}),
      ...(prompt ? { prompt } : {}),
      ...(wall.host ? { host: wall.host } : {}),
    },
  };
}
