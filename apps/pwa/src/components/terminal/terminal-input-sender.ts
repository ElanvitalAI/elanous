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
  /** The connection did not come up: the view may hold these keys for the next one. False = nobody holds them. */
  hold?: (data: string) => boolean;
}

export function createTerminalInputSender({
  send, ready, getSessionId, terminalId, getPeerId, log, shellReady, hold,
}: TerminalInputSenderOptions) {
  let shellOpen = !shellReady;
  let lineLost = false;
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

  /** Keys that never left: held for the next connection when the view does that, else reported. */
  const keepOrDrop = (reason: unknown, pending = '') => {
    const waiting = queue.join('') + pending;
    if (disposed || (waiting && !hold?.(waiting))) { drop(reason, pending); return; }
    queue.length = 0;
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
    if (!readySessionId || !shellOpen || disposed || lineLost) return;
    for (const data of queue.splice(0)) void transmit(data);
  };

  if (shellReady) void shellReady.then(() => { shellOpen = true; drain(); });

  void ready.then(
    (sessionId) => {
      if (disposed) return;
      if (lineLost) return;
      if (!sessionId) {
        readinessFailed = true;
        readinessError = 'ACP handshake returned no session';
        keepOrDrop(readinessError);
        return;
      }
      readySessionId = sessionId;
      drain();
    },
    (error) => {
      if (lineLost) return;
      readinessFailed = true;
      readinessError = error;
      keepOrDrop(error);
    },
  );

  return {
    confirmSession(sessionId: string) {
      if (!disposed && readySessionId && sessionId) sessionConfirmedAfterReady = true;
    },
    lineLost() {
      if (disposed || lineLost) return;
      lineLost = true;
      if (queue.length > 0) keepOrDrop('connection-closed');
    },
    /** Keys typed before the shell was there are for the one before it: they are reported, not sent. */
    discardWaiting(reason: string) {
      if (queue.length > 0) drop(reason);
    },
    /** This connection ends and the next one takes over: what never left goes along. */
    handOver(reason: string) {
      if (queue.length > 0) keepOrDrop(reason);
    },
    push(data: string) {
      if (disposed) return;
      if (lineLost) { keepOrDrop('connection-closed', data); return; }
      if (readinessFailed) {
        keepOrDrop(readinessError, data);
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
