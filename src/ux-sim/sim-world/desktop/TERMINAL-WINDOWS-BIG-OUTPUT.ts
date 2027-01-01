// TERMINAL-WINDOWS-BIG-OUTPUT (CEO 12-24) — 5 MB of output ends in 2 seconds in the real public Windows app.
//
// S: the public Windows app took 46 s to show a 5 MB print; the landed batching brought it to 2~4 s — still over the budget.
// Q: does the shipped path end a 5 MB print inside 2 s, measured three times? While the output runs, does a stop stop it?
//    Is the last line on the screen at the end?
// A: a real shell behind the real server prints 5 MB while the page (libghostty) watches: each print ends inside the
//    budget three times, a stop in mid-print takes the prompt back at once, and the last line stays on the screen.
import { readFileSync } from 'node:fs';
import * as acp from '@agentclientprotocol/sdk';
import { GhosttyRuntime, GhosttyTerminalCore } from '../../../../apps/pwa/src/components/terminal/ghostty/core.js';
import { TerminalCatchUp } from '../../../../apps/pwa/src/components/terminal/terminal-catch-up.js';
import { parseElanousTermEnvelope } from '../../../acp/elanous-extensions.js';
import { runAcpServer } from '../../../acp/server.js';
import type { AcpConnectionHandler } from '../../../acp/transport/index.js';
import { createInProcessAcpBridge } from '../../../tui-client/acp-transport-local.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const ROWS = 24;
const MB = 1024 * 1024;
/** 5 MB of output in lines of about 66 bytes: a print like a build log. */
const LINES = 80_000;

async function daemon() {
  const stop = new AbortController(); let accept!: AcpConnectionHandler;
  let done!: Promise<unknown>;
  await new Promise<void>((resolve) => {
    done = runAcpServer({ extMethodAllowlist: ['terminal/'], shutdownSignal: stop.signal,
      transportFactory: async (onPeer) => { accept = onPeer; resolve(); return { kind: 'in-process', address: 'big-output://', close: async () => {} }; } });
  });
  return { accept: (...a: Parameters<AcpConnectionHandler>) => accept(...a), end: async () => { stop.abort(); await done; } };
}

/** The page: one terminal that watches the shell through the real server. */
function page(cwd: string) {
  const core = new GhosttyTerminalCore(GhosttyRuntime.fromBytes(readFileSync(new URL('../../../../apps/pwa/public/libghostty/ghostty-vt.wasm', import.meta.url))), 80, ROWS);
  const catchUp = new TerminalCatchUp((data) => core.write(data));
  const rows = () => core.snapshot().rowData.map((r) => r.text.trimEnd());
  let came = 0; let messages = 0; let maxChunk = 0; let exited = false;
  return {
    core, rows, came: () => came, messages: () => messages, maxChunk: () => maxChunk, resetMaxChunk: () => { maxChunk = 0; }, exited: () => exited,
    async connect(at: { accept: AcpConnectionHandler }) {
      const bridge = createInProcessAcpBridge();
      const close = async () => { try { await bridge.a.writable.close(); } catch { /* closed */ } };
      let on = true;
      void Promise.resolve(at.accept({ readable: bridge.a.readable, writable: bridge.a.writable, peerId: `page-${Math.random()}`, close } as never)).catch(() => {});
      catchUp.connecting();
      const link = acp.client({ name: 'page' }).onNotification(acp.methods.client.session.update, ({ params }) => {
        const u = params.update as { sessionUpdate: string; content?: { text?: string } };
        const env = on && u.sessionUpdate === 'agent_thought_chunk' ? parseElanousTermEnvelope(u.content?.text ?? '') : null;
        if (env?.method === 'terminalOutput') {
          came += env.payload.data.length; messages += 1;
          if (env.payload.data.length > maxChunk) maxChunk = env.payload.data.length;
          catchUp.output(env.payload);
        } else if (env?.method === 'terminalExit') {
          exited = true;
        }
      }).connect(acp.ndJsonStream(bridge.b.writable, bridge.b.readable));
      await link.agent.request(acp.methods.agent.initialize, { protocolVersion: 1, clientCapabilities: { _meta: { elanous: { term: { terminalOutput: true, terminalExit: true } } } } });
      const sessionId = (await link.agent.request(acp.methods.agent.session.new, { cwd, mcpServers: [] })).sessionId;
      const r = await link.agent.request('terminal/spawn', { sessionId, terminalId: 'bigout', cwd, shell: '/bin/sh', cols: 80, rows: ROWS, replay: true, readUpTo: catchUp.readUpTo }) as { status: string; shell: string; at: number; missed?: string; snapshot?: string };
      if (r.missed !== undefined) core.write(r.missed);
      else if (r.snapshot) core.write(`\x1b[2J\x1b[H${r.snapshot.split('\n').join('\r\n')}`);
      catchUp.goOnFrom({ shell: r.shell, at: r.at });
      return {
        type: (data: string) => link.agent.request('terminal/input', { sessionId, terminalId: 'bigout', data, peerId: 'page' }),
        cut: () => { on = false; link.close(); void close(); },
      };
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TERMINAL-WINDOWS-BIG-OUTPUT',
  title: '5 MB of output ends in 2 seconds measured three times; a stop stops it mid-print; the last line stays on the screen',
  async run(ctx) {
    const cwd = ctx.universeRoot; const host = await daemon(); const p = page(cwd);
    let line: Awaited<ReturnType<typeof p.connect>>;
    try {
      line = await p.connect(host);
      await wait(300);
      for (let run = 1; run <= 3; run++) {
        ctx.recorder.step(`measure-run-${run}`);
        const marker = `5MB-DONE-${run}`;
        // Measured three times, each on a quiet machine: one attempt that a load spike pushed past the budget gets one
        // more try, and both attempts stay in the receipt. Two over the budget in a row is real, not load.
        const attempts: number[] = [];
        let ended = false; let ms = 0; let msgs = 0; let measuredBytes = 0;
        for (let attempt = 1; attempt <= 2 && !(ended && ms < 2000); attempt++) {
          p.resetMaxChunk();
          const before = p.came(); const msgs0 = p.messages();
          const t0 = Date.now();
          await line.type(`awk 'BEGIN { s="${'x'.repeat(60)}"; for (i = 1; i <= ${LINES}; i++) print i, s }'; echo ${marker}\r`);
          ended = false;
          for (let i = 0; i < 600 && !ended; i++) {
            ended = p.came() - before >= 5 * MB && p.rows().some((r) => r.includes(marker));
            if (!ended) await wait(10);
          }
          ms = Date.now() - t0;
          msgs = p.messages() - msgs0;
          measuredBytes = Math.max(measuredBytes, p.came() - before);
          attempts.push(ms);
        }
        const maxChunk = p.maxChunk();
        ctx.recorder.event('terminal-windows-big-output:5mb-ends', { run, attempts, bytes: measuredBytes, messages: msgs, maxChunk });
        if (!ended) return fail('print-did-not-end', `run ${run}: last attempt ${ms} ms, ${attempts.join(' · ')} ms`);
        if (ms >= 2000 && attempts.length === 2 && attempts[0] >= 2000)
          return fail('over-2-seconds', `run ${run}: ${attempts.join(' · ')} ms (${msgs} messages)`);
        if (msgs > 40)
          return fail('too-many-messages', `run ${run}: expected <= 40 messages for 5 MB, observed ${msgs} (${attempts.join(' · ')} ms)`);
        if (maxChunk > 512 * 1024)
          return fail('message-over-flush-kb', `run ${run}: expected each message <= ${512 * 1024} chars, observed ${maxChunk}`);
      }
      ctx.recorder.step('last-line-on-screen');
      p.core.scrollViewport('bottom');
      if (!p.rows().some((r) => r.includes('5MB-DONE-3'))) return fail('last-line-not-on-screen', p.rows().join('|'));

      ctx.recorder.step('stop-while-it-prints');
      const before = p.came();
      await line.type(`awk 'BEGIN { s="${'y'.repeat(60)}"; for (i = 1; i <= 400000; i++) print i, s }'\r`);
      for (let i = 0; i < 1000 && p.came() - before < 1024 * 1024; i++) await wait(5); // the print is in the middle of running
      if (p.came() - before < 512 * 1024) return fail('print-never-ran', `${p.came() - before} bytes`);
      const t0 = Date.now();
      await line.type('\x03'); // Stop, while the output runs
      await line.type('echo STOP-OK\r');
      let back = false;
      for (let i = 0; i < 300 && !back; i++) { back = p.rows().some((r) => r.includes('STOP-OK')); if (!back) await wait(10); }
      const stoppedMs = Date.now() - t0;
      if (!back) return fail('stop-did-not-take-it-back', `no prompt ${Date.now() - t0} ms after the stop`);
      if (stoppedMs >= 2000) return fail('stop-too-late', `${stoppedMs} ms`);
      const settled = p.came();
      await wait(400);
      if (p.came() - settled > 1024 * 1024) return fail('output-after-stop', `${p.came() - settled} bytes kept coming`);
      ctx.recorder.step('tail-flushed-on-exit');
      await line.type(`awk 'BEGIN { for (i = 1; i <= 500; i++) print "pre-" i }'; echo TAIL-BEFORE-EXIT; exit 0\r`);
      for (let i = 0; i < 300 && !p.exited(); i++) await wait(10);
      if (!p.exited()) return fail('shell-did-not-exit', 'expected terminalExit after exit 0, observed none');
      if (!p.rows().some((r) => r.includes('TAIL-BEFORE-EXIT'))) {
        return fail('tail-lost-on-exit', `expected TAIL-BEFORE-EXIT on screen before terminalExit, observed: ${p.rows().slice(-5).join('|')}`);
      }
      line.cut();
      return { ok: true };
    } catch (e) {
      return fail('scene-failed', e instanceof Error ? `${e.name}: ${e.message}` : String(e));
    } finally {
      const { __resetPreviewTapRegistry, findPreviewTerminalsById } = await import('../../../web-terminal/preview-tap-registry.js');
      const left = findPreviewTerminalsById('bigout').map((m) => m.pt);
      __resetPreviewTapRegistry();
      for (const pt of left) pt.stop();
      p.core.dispose();
      await host.end();
    }
  },
}];