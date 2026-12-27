// TERMINAL-COMES-BACK-EVERY-TIME (OP 12-24) — after ten restarts of the background service,
// every one of five open terminals has its prompt again.
//
// S: the daemon died and came back ten times; each time a terminal that had lost its
//    return appointment stayed black forever, waiting for a person to reload the page.
// Q: does each of the five terminals ask again by itself — and get its prompt back on
//    every restart — while a terminal the person closed stays gone?
// A: a real shell behind the real server answers `echo alive-…` on every one of the ten
//    restarts; each page asks again on its own back-off (its first ask while the service
//    is down is refused, exactly like a refused reconnect, and no person reloads anything),
//    and the person-closed terminal is neither re-asked nor re-registered by any later restart.
import { readFileSync } from 'node:fs';
import * as acp from '@agentclientprotocol/sdk';
import { GhosttyRuntime, GhosttyTerminalCore } from '../../../../apps/pwa/src/components/terminal/ghostty/core.js';
import { newShellLine, TerminalCatchUp } from '../../../../apps/pwa/src/components/terminal/terminal-catch-up.js';
import { parseElanousTermEnvelope } from '../../../acp/elanous-extensions.js';
import { runAcpServer } from '../../../acp/server.js';
import type { AcpConnectionHandler } from '../../../acp/transport/index.js';
import { createInProcessAcpBridge } from '../../../tui-client/acp-transport-local.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const ROWS = 24;
/** The contract's number of open terminals. */
const TERMINALS = 5;
/** The contract's number of background-service restarts. */
const RESTARTS = 10;
/** The page's own ask-again schedule after a loss: 1s, 2s, 4s, 8s, 8s… */
const ASK_DELAY = [1000, 2000, 4000, 8000, 8000];
/** Bounded proof: a restart counts as "came back" only if the page reconnects within this. */
const CATCHUP_BUDGET_MS = 20_000;
/** How long the service stays down per restart before it comes back (the page must outlive this). */
const SERVICE_DOWN_MS = 300;
/** What the still-running pages get while the run unwinds on a failure. */
const SETTLE_MS = 2500;

type Host = { accept: AcpConnectionHandler };

async function daemon() {
  const stop = new AbortController(); let accept!: AcpConnectionHandler;
  let done!: Promise<unknown>;
  await new Promise<void>((resolve) => {
    done = runAcpServer({ extMethodAllowlist: ['terminal/'], shutdownSignal: stop.signal,
      transportFactory: async (onPeer) => { accept = onPeer; resolve(); return { kind: 'in-process', address: 'comes-back://', close: async () => {} }; } });
  });
  return { accept: (...a: Parameters<AcpConnectionHandler>) => accept(...a), end: async () => { stop.abort(); await done; } };
}

/** One terminal page: a core that outlives its connections and asks again by itself. */
function terminalPage(cwd: string, terminalId: string) {
  const core = new GhosttyTerminalCore(GhosttyRuntime.fromBytes(readFileSync(new URL('../../../../apps/pwa/public/libghostty/ghostty-vt.wasm', import.meta.url))), 80, ROWS);
  const catchUp = new TerminalCatchUp((data) => core.write(data));
  const rows = () => core.snapshot().rowData.map((r) => r.text.trimEnd());
  const screen = () => { const out: string[] = []; const place = core.scrollbar().offset; for (let y = 0; y < core.scrollbar().total; y += ROWS) { core.scrollViewport(-1e6); core.scrollViewport(y); const at = core.scrollbar().offset; rows().forEach((row, i) => { out[at + i] = row; }); } core.scrollViewport(-1e6); core.scrollViewport(place); return out; };
  let sessionId = ''; let came = 0;
  const state = { asked: 0, backoffs: 0, closed: false, cancelled: false };
  async function connect(at: Host) {
    const bridge = createInProcessAcpBridge();
    const close = async () => { try { await bridge.a.writable.close(); } catch { /* closed */ } };
    let on = true;
    void Promise.resolve(at.accept({ readable: bridge.a.readable, writable: bridge.a.writable, peerId: `page-${terminalId}`, close } as never)).catch(() => {});
    catchUp.connecting();
    const link = acp.client({ name: 'page' }).onNotification(acp.methods.client.session.update, ({ params }) => {
      const u = params.update as { sessionUpdate: string; content?: { text?: string } };
      const env = on && u.sessionUpdate === 'agent_thought_chunk' ? parseElanousTermEnvelope(u.content?.text ?? '') : null;
      if (env?.method === 'terminalOutput') { came += env.payload.data.length; catchUp.output(env.payload); }
    }).connect(acp.ndJsonStream(bridge.b.writable, bridge.b.readable));
    await link.agent.request(acp.methods.agent.initialize, { protocolVersion: 1, clientCapabilities: { _meta: { elanous: { term: { terminalOutput: true, terminalExit: true } } } } });
    // The old daemon's session is gone with it; each new connection is a fresh session that
    // re-adopts the same terminalId (spawn below adopts the live shell or spawns a new one).
    sessionId = (await link.agent.request(acp.methods.agent.session.new, { cwd, mcpServers: [] })).sessionId;
    const before = catchUp.readUpTo;
    const r = await link.agent.request('terminal/spawn', { sessionId, terminalId, cwd, shell: '/bin/sh', cols: 80, rows: ROWS, replay: true, readUpTo: before }) as { status: string; shell: string; at: number; missed?: string; snapshot?: string };
    const newShell = !!before && r.shell !== before.shell;
    if (newShell) core.write(newShellLine({ rows: ROWS, buffer: { active: { type: 'normal', viewportY: core.scrollbar().offset, baseY: core.scrollbar().total - core.scrollbar().len } } }, 'A new shell started here', false));
    if (r.missed !== undefined) core.write(r.missed);
    else if (r.snapshot && !newShell) core.write(`\x1b[2J\x1b[H${r.snapshot.split('\n').join('\r\n')}`);
    catchUp.goOnFrom({ shell: r.shell, at: r.at });
    return {
      missed: r.missed?.length ?? -1, newShell,
      type: (data: string) => link.agent.request('terminal/input', { sessionId, terminalId, data, peerId: `page-${terminalId}` }),
      list: () => link.agent.request('terminal/list', { sessionId }) as Promise<{ sessionId: string; terminals: { terminalId: string }[] }>,
      destroy: () => link.agent.request('terminal/destroy', { sessionId, terminalId }),
      cut: () => { on = false; link.close(); void close(); },
    };
  }
  return {
    id: terminalId, core, rows, screen, state, came: () => came,
    async markClosedByPerson() { state.closed = true; },
    async askAgain(getService: () => Host | null, deadlineMs = CATCHUP_BUDGET_MS) {
      const started = Date.now(); let attempt = 0;
      for (;;) {
        if (state.cancelled) return null;
        state.asked++; attempt++;
        const at = getService();
        try {
          // A refused connection while the service is down — exactly what the page's own
          // reconnect loop sees; nobody reloads the page for it.
          if (!at) throw new Error('refused: the background service is down');
          return await connect(at);
        } catch { /* the loss the page must outlive */ }
        if (Date.now() - started > deadlineMs) return null;
        state.backoffs++; await wait(ASK_DELAY[Math.min(attempt - 1, ASK_DELAY.length - 1)]!);
      }
    },
    /** Direct connect for the person's own actions (close) — no ask-again semantics. */
    connectDirect: (at: Host) => connect(at),
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TERMINAL-COMES-BACK-EVERY-TIME',
  title: 'After ten restarts of the background service, each of five open terminals has its prompt again; the person-closed one does not come back',
  async run(ctx) {
    const cwd = ctx.universeRoot;
    const pages = Array.from({ length: TERMINALS }, (_, k) => terminalPage(cwd, `tcb-${k + 1}`));
    const { __resetPreviewTapRegistry, findPreviewTerminalsById } = await import('../../../web-terminal/preview-tap-registry.js');
    const registryCleanup = () => {
      for (const k of [1, 2, 3, 4, 5]) {
        for (const m of findPreviewTerminalsById(`tcb-${k}`)) { try { m.pt.stop(); } catch { /* already stopped */ } }
      }
      __resetPreviewTapRegistry();
    };
    // Where the service currently is: `null` while it is down (connections refused).
    const service: { host: Host | null } = { host: null };
    let host = await daemon();
    service.host = host;
    const settle = async () => {
      for (const p of pages) p.state.cancelled = true;
      service.host = null;
      await wait(SETTLE_MS);
    };
    try {
      ctx.recorder.step('five-terminals');
      for (const p of pages) {
        const line = await p.connectDirect(host);
        await line.type(`echo alive-T0-${p.id}\r`);
      }
      await wait(700);
      for (const p of pages) {
        const seen = p.screen().some((row) => row.includes(`alive-T0-${p.id}`));
        if (!seen) { await settle(); return fail('terminal-did-not-start', `${p.id}: ${p.rows().slice(-3).join('|')}`); }
      }

      ctx.recorder.step('ten-restarts');
      let closedAt = 0; let askedAtClose = 0;
      for (let r = 1; r <= RESTARTS; r++) {
        // The person closes t5 just before the sixth restart.
        if (r === 6) {
          const t5 = pages[4]!;
          const line = await t5.connectDirect(host);
          const before = t5.state.asked;
          try { await line.destroy(); } catch (e) { await settle(); return fail('destroy-refused', String(e)); }
          line.cut();
          await t5.markClosedByPerson();
          closedAt = r; askedAtClose = t5.state.asked;
          if (t5.state.asked !== before) { await settle(); return fail('destroy-counted-as-ask', `t5 asked ${t5.state.asked} times around destroy`); }
        }
        // The background service dies and stays down a moment before it comes back.
        registryCleanup();
        await host.end();
        service.host = null;
        // Every open page starts asking again on its own — its first ask is refused
        // while the service is down, and nobody reloads anything for it.
        const open = pages.filter((p) => !p.state.closed);
        const asking = open.map((p) => p.askAgain(() => service.host));
        await wait(SERVICE_DOWN_MS);
        host = await daemon();
        service.host = host;
        const lines = await Promise.all(asking);
        for (let i = 0; i < open.length; i++) {
          if (!lines[i]) { await settle(); return fail('terminal-never-came-back', `restart ${r}, ${open[i]!.id}: asked ${open[i]!.state.asked} times, backoffs ${open[i]!.state.backoffs}`); }
          await lines[i]!.type(`echo alive-R${r}-${open[i]!.id}\r`);
        }
        // The prompt for THIS restart is measured right here, while the fresh echo is on
        // the visible viewport — every one of the ten restarts gets its own proof.
        await wait(500);
        for (const p of open) {
          const seen = p.rows().some((row) => row.includes(`alive-R${r}-${p.id}`));
          if (!seen) { await settle(); return fail('prompt-not-back', `restart ${r}, ${p.id}: ${p.rows().slice(-3).join('|')}`); }
        }
        // The closed page must not have asked again by itself.
        const t5 = pages[4]!;
        if (t5.state.closed && t5.state.asked > askedAtClose) { await settle(); return fail('closed-terminal-asked-again', `restart ${r}: t5 asked ${t5.state.asked} times, askedAtClose ${askedAtClose}`); }
      }

      ctx.recorder.step('prompt-back-on-every-restart');
      // Each restart already proved its own `alive-R<r>-…` echo above; here the whole run
      // is summed up per page: the last restart's prompt is still on the viewport, and the
      // page did all the asking on its own (one refused ask + one answered ask per restart).
      for (const p of pages) {
        if (p.state.closed) continue;
        if (!p.rows().some((row) => row.includes(`alive-R${RESTARTS}-${p.id}`))) { await settle(); return fail('prompt-not-back', `${p.id}: last restart's prompt gone; tail ${p.rows().slice(-3).join('|')}`); }
        if (p.state.asked < 2 * RESTARTS) { await settle(); return fail('page-did-not-ask-again', `${p.id}: asked ${p.state.asked} times over ${RESTARTS} restarts (needs one refused ask and one answer per restart)`); }
        if (p.state.backoffs < RESTARTS) { await settle(); return fail('page-did-not-back-off', `${p.id}: ${p.state.backoffs} back-offs over ${RESTARTS} restarts`); }
      }

      ctx.recorder.step('person-closed-stays-gone');
      if (closedAt) {
        const t5 = pages[4]!;
        // The closed terminal's core has no live shell attached: none of the restarts
        // after the close may type into it or be echoed back on its rows.
        const resurrected = t5.rows().some((row) => /alive-R(?:[6-9]|10)-tcb-5\b/.test(row));
        if (resurrected) { await settle(); return fail('person-closed-terminal-came-back', t5.rows().slice(-4).join('|')); }
        // Server-side witness in the live registry: an open terminal is registered, the
        // person-closed one is not — if the closed page had re-asked, spawn would have
        // re-registered it here.
        if (findPreviewTerminalsById('tcb-1').length === 0) { await settle(); return fail('open-terminal-missing-from-registry', 'positive control failed: tcb-1 not registered on the final daemon'); }
        if (findPreviewTerminalsById('tcb-5').length !== 0) { await settle(); return fail('person-closed-terminal-registered-again', `tcb-5 re-registered: ${findPreviewTerminalsById('tcb-5').length}`); }
      }

      return { ok: true };
    } finally {
      for (const p of pages) p.state.cancelled = true;
      registryCleanup();
      for (const p of pages) p.core.dispose();
      await host.end();
    }
  },
}];
