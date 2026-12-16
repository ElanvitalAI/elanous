/** A Next REPL child asks its host for the existing authenticated member session. */
const CALL = 'elanous.member-board-session.call';
const RESULT = 'elanous.member-board-session.result';

export type MemberBoardSession = { nexusUrl: string; sessionToken: string; appSlug?: string };
export type MemberBoardSessionSource = () => MemberBoardSession | undefined;
export type MemberBoardSessionCall = { type: typeof CALL; callId: string };
export type MemberBoardSessionResult = { type: typeof RESULT; callId: string; session?: MemberBoardSession };

/** Validates an optional member-bound appSlug before crossing the Next IPC boundary. */
export function isValidMemberBoardAppSlug(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9](?:[a-z0-9-]{0,22}[a-z0-9])?$/.test(value);
}

function normalizeMemberBoardSession(value: unknown): MemberBoardSession | undefined {
  try {
    return readMemberBoardSession(value);
  } catch { return undefined; }
}

function readMemberBoardSession(value: unknown): MemberBoardSession | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const row = value as Partial<MemberBoardSession>;
  const { nexusUrl, sessionToken, appSlug } = row;
  if (typeof nexusUrl !== 'string' || !nexusUrl || typeof sessionToken !== 'string' || !sessionToken) {
    return undefined;
  }
  if (appSlug !== undefined && !isValidMemberBoardAppSlug(appSlug)) {
    return undefined;
  }
  return {
    nexusUrl,
    sessionToken,
    ...(appSlug !== undefined ? { appSlug } : {}),
  };
}

export function isMemberBoardSessionCall(value: unknown): value is MemberBoardSessionCall {
  const row = value as Partial<MemberBoardSessionCall> | null;
  return !!row && row.type === CALL && typeof row.callId === 'string';
}

export function answerMemberBoardSessionCall(source: MemberBoardSessionSource | null, call: MemberBoardSessionCall): MemberBoardSessionResult {
  let raw: MemberBoardSession | undefined;
  try { raw = source?.(); } catch { /* missing host identity stays anonymous */ }
  const session = normalizeMemberBoardSession(raw);
  return { type: RESULT, callId: call.callId, ...(session ? { session } : {}) };
}

export function requestMemberBoardSession(
  proc: Pick<NodeJS.Process, 'send' | 'on' | 'off'> = process,
  timeoutMs = 2_000,
): Promise<MemberBoardSession | undefined> {
  if (typeof proc.send !== 'function') return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const callId = crypto.randomUUID();
    const done = (session?: MemberBoardSession) => {
      clearTimeout(timer);
      proc.off('message', onMessage);
      resolve(session);
    };
    const onMessage = (value: unknown) => {
      const row = value as Partial<MemberBoardSessionResult> | null;
      if (!row || row.type !== RESULT || row.callId !== callId) return;
      done(normalizeMemberBoardSession(row.session));
    };
    const timer = setTimeout(() => done(), timeoutMs);
    proc.on('message', onMessage);
    try { proc.send!({ type: CALL, callId } satisfies MemberBoardSessionCall); }
    catch { done(); }
  });
}
