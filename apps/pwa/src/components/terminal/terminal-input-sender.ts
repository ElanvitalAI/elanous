interface TerminalInputSenderOptions {
  send: (method: string, params: {
    sessionId: string;
    terminalId: string;
    data: string;
    peerId: string;
  }) => Promise<unknown>;
  ready: Promise<string>;
  getSessionId: () => string;
  terminalId: string;
  getPeerId: () => string;
  log: (event: string, details: { reason: string; dropped: number }) => void;
  /** 셸이 입력을 받을 준비가 됐나 — 새로 뜬 셸은 첫 출력(프롬프트)까지 입력을 «모아 둔다».
   *  종전엔 ACP 핸드셰이크만 기다려, 셸이 아직 안 만들어진 7초 사이의 입력이 `unknown_terminal` 로 조용히 사라지거나
   *  아직 줄 편집기가 안 뜬 셸에 섞여 `cd` → `ccd` · ↑ → `^[[A` 가 됐다(2026-09-28 운영 · 부하 300 대 · 실 브라우저). */
  shellReady?: Promise<void>;
}

export function createTerminalInputSender({
  send, ready, getSessionId, terminalId, getPeerId, log, shellReady,
}: TerminalInputSenderOptions) {
  let shellOpen = !shellReady;
  const queue: string[] = [];
  let readySessionId = '';
  let sessionConfirmedAfterReady = false;
  let lostBytes = 0;
  let lostReason: unknown;
  let disposed = false;
  let readinessFailed = false;
  let readinessError: unknown;

  const drop = (reason: unknown, pending = '') => {
    if (disposed) return;
    const dropped = new TextEncoder().encode(pending + queue.join('')).length;
    queue.length = 0;
    log('webterm.input.send-error', { reason: String(reason), dropped });
  };

  const reportLost = () => {
    if (lostBytes === 0 || disposed) return;
    const dropped = lostBytes;
    lostBytes = 0;
    log('webterm.input.send-error', { reason: String(lostReason), dropped });
  };

  /** TERMINAL-KEYS-PIPELINED — every key goes at once; waiting for the answer to the one before made typing as slow as the
   *  line. The connection keeps the order. A key whose answer never came is reported, never sent again: it may have arrived.
   *  Keys lost together are one report, and no key still on its way holds it back. */
  const transmit = async (data: string) => {
    try {
      const currentSessionId = getSessionId();
      await send('terminal/input', {
        sessionId: sessionConfirmedAfterReady && currentSessionId ? currentSessionId : readySessionId,
        terminalId, data, peerId: getPeerId(),
      });
    } catch (error) {
      if (lostBytes === 0) { lostReason = error; setTimeout(reportLost, 0); }
      lostBytes += new TextEncoder().encode(data).length;
    }
  };

  const drain = () => {
    if (!readySessionId || !shellOpen || disposed) return;
    for (const data of queue.splice(0)) void transmit(data);
  };

  if (shellReady) void shellReady.then(() => { shellOpen = true; drain(); });

  void ready.then(
    (sessionId) => {
      if (disposed) return;
      if (!sessionId) {
        readinessFailed = true;
        readinessError = 'ACP handshake returned no session';
        drop(readinessError);
        return;
      }
      readySessionId = sessionId;
      drain();
    },
    (error) => {
      readinessFailed = true;
      readinessError = error;
      drop(error);
    },
  );

  return {
    confirmSession(sessionId: string) {
      if (!disposed && readySessionId && sessionId) sessionConfirmedAfterReady = true;
    },
    /** Keys typed before the shell was there are for the one before it: they are reported, not sent. */
    discardWaiting(reason: string) {
      if (queue.length > 0) drop(reason);
    },
    push(data: string) {
      if (disposed) return;
      if (readinessFailed) {
        drop(readinessError, data);
        return;
      }
      queue.push(data);
      drain();
    },
    dispose() {
      reportLost();
      disposed = true;
      queue.length = 0;
    },
  };
}
