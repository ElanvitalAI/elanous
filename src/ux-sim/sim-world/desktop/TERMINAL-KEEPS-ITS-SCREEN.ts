// TERMINAL-KEEPS-ITS-SCREEN (CEO 12-24) — a lost line takes nothing from the terminal on the screen.
//
// S: at every retry the page threw its terminal away; with the daemon gone it was black, and what had scrolled up never came back.
// Q: does the page go on where it stopped: nothing missing, nothing twice, the place it was scrolled to unchanged?
// A: a real shell behind the real server prints numbered lines while the line is cut again and again; the terminal the page
//    uses (libghostty) then holds each number once, in order. After a restart the old text stays, one line tells of the new shell.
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
/** The page's terminal keeps about 950 lines of 80 columns: all of these stay readable in it. */
const ROW_COUNT = 800;

async function daemon() {
  const stop = new AbortController(); let accept!: AcpConnectionHandler;
  let done!: Promise<unknown>;
  await new Promise<void>((resolve) => {
    done = runAcpServer({ extMethodAllowlist: ['terminal/'], shutdownSignal: stop.signal,
      transportFactory: async (onPeer) => { accept = onPeer; resolve(); return { kind: 'in-process', address: 'keeps-screen://', close: async () => {} }; } });
  });
  return { accept: (...a: Parameters<AcpConnectionHandler>) => accept(...a), end: async () => { stop.abort(); await done; } };
}

/** The page: one terminal that outlives its connections. */
function page(cwd: string) {
  const core = new GhosttyTerminalCore(GhosttyRuntime.fromBytes(readFileSync(new URL('../../../../apps/pwa/public/libghostty/ghostty-vt.wasm', import.meta.url))), 80, ROWS);
  const catchUp = new TerminalCatchUp((data) => core.write(data));
  const rows = () => core.snapshot().rowData.map((r) => r.text.trimEnd());
  const bar = () => core.scrollbar();
  let sessionId = ''; let came = 0;
  return {
    core, rows, bar, came: () => came,
    all() {
      const place = bar().offset; const out: string[] = [];
      for (let y = 0; y < bar().total; y += ROWS) { core.scrollViewport(-1e6); core.scrollViewport(y); const at = bar().offset; rows().forEach((row, i) => { out[at + i] = row; }); }
      core.scrollViewport(-1e6); core.scrollViewport(place);
      return out;
    },
    async connect(at: { accept: AcpConnectionHandler }, back: boolean) {
      const bridge = createInProcessAcpBridge();
      const close = async () => { try { await bridge.a.writable.close(); } catch { /* closed */ } };
      let on = true;
      void Promise.resolve(at.accept({ readable: bridge.a.readable, writable: bridge.a.writable, peerId: `page-${Math.random()}`, close } as never)).catch(() => {});
      catchUp.connecting();
      const link = acp.client({ name: 'page' }).onNotification(acp.methods.client.session.update, ({ params }) => {
        const u = params.update as { sessionUpdate: string; content?: { text?: string } };
        const env = on && u.sessionUpdate === 'agent_thought_chunk' ? parseElanousTermEnvelope(u.content?.text ?? '') : null;
        if (env?.method === 'terminalOutput') { came += env.payload.data.length; catchUp.output(env.payload); }
      }).connect(acp.ndJsonStream(bridge.b.writable, bridge.b.readable));
      await link.agent.request(acp.methods.agent.initialize, { protocolVersion: 1, clientCapabilities: { _meta: { elanous: { term: { terminalOutput: true, terminalExit: true } } } } });
      if (back && sessionId) await link.agent.request(acp.methods.agent.session.load, { sessionId, cwd, mcpServers: [] });
      else sessionId = (await link.agent.request(acp.methods.agent.session.new, { cwd, mcpServers: [] })).sessionId;
      const before = catchUp.readUpTo;
      const r = await link.agent.request('terminal/spawn', { sessionId, terminalId: 'keeps', cwd, shell: '/bin/sh', cols: 80, rows: ROWS, replay: true, readUpTo: before }) as { status: string; shell: string; at: number; missed?: string; snapshot?: string };
      const newShell = !!before && r.shell !== before.shell;
      if (newShell) core.write(newShellLine({ rows: ROWS, buffer: { active: { type: 'normal', viewportY: bar().offset, baseY: bar().total - bar().len } } }, 'A new shell started here', false));
      if (r.missed !== undefined) core.write(r.missed);
      else if (r.snapshot && !newShell) core.write(`\x1b[2J\x1b[H${r.snapshot.split('\n').join('\r\n')}`);
      catchUp.goOnFrom({ shell: r.shell, at: r.at });
      return {
        missed: r.missed?.length ?? -1, newShell,
        type: (data: string) => link.agent.request('terminal/input', { sessionId, terminalId: 'keeps', data, peerId: 'page' }),
        cut: () => { on = false; link.close(); void close(); },
      };
    },
  };
}
const numbers = (rows: readonly string[], name: string) => rows.flatMap((r) => { const m = r.match(new RegExp(`^${name}(\\d+)$`)); return m ? [Number(m[1])] : []; });
/** Where the row of numbers is not 1, 2, 3 … */
const broken = (seen: number[], from: number, to: number) => {
  for (let i = 0; i <= to - from; i++) if (seen[i] !== from + i) return `place ${i}: ${seen.slice(Math.max(0, i - 2), i + 3).join(',')} (expected ${from + i})`;
  return seen.length === to - from + 1 ? '' : `${seen.length} numbers, expected ${to - from + 1}`;
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TERMINAL-KEEPS-ITS-SCREEN',
  title: 'A lost line takes nothing from the terminal on the screen, and nothing comes twice',
  async run(ctx) {
    const cwd = ctx.universeRoot; const p = page(cwd); let host = await daemon();
    try {
      ctx.recorder.step('cut-while-it-prints');
      let line = await p.connect(host, false);
      await wait(300);
      await line.type(`i=0; while [ $i -lt ${ROW_COUNT} ]; do i=$((i+1)); echo row$i; [ $((i % 5)) = 0 ] && sleep 0.01; done; echo done-rows\r`);
      let caught = 0;
      for (let cut = 0; cut < 6; cut++) {
        await wait(120); line.cut(); await wait([0, 5, 150][cut % 3]!);
        line = await p.connect(host, true); caught += Math.max(0, line.missed);
        if (line.missed < 0 || line.newShell) return fail('did-not-go-on', JSON.stringify(line));
      }
      for (let i = 0; i < 500 && !p.all().includes('done-rows'); i++) await wait(20);
      const gap = broken(numbers(p.all(), 'row'), 1, ROW_COUNT);
      if (gap) return fail('rows-missing-or-twice', gap);
      if (caught === 0) return fail('nothing-was-missed', 'the cuts did not hit any output');

      ctx.recorder.step('place-stays');
      p.core.scrollViewport(-300);
      for (let i = 0; i < 9 && !p.rows()[0]!.startsWith('row'); i++) p.core.scrollViewport(-1); // macOS sh may say something of its own between
      const top = p.rows()[0]!;
      await line.type("sleep 0.1; i=0; while [ $i -lt 60 ]; do i=$((i+1)); echo late$i; done\r");
      line.cut(); const whileGone = p.rows()[0]!; await wait(700); line = await p.connect(host, true); await wait(300);
      if (!/^row\d+$/.test(top) || whileGone !== top || p.rows()[0] !== top) return fail('place-moved', `${top} -> ${whileGone} -> ${p.rows()[0]}`);
      const late = broken(numbers(p.all(), 'late'), 1, 60);
      if (late) return fail('late-rows-missing-or-twice', late);

      ctx.recorder.step('more-than-is-kept');
      p.core.scrollViewport('bottom');
      await line.type("sleep 0.1; awk 'BEGIN { for (i = 1; i <= 200000; i++) print \"big\" i }'; echo big-done\r");
      line.cut(); await wait(3000); line = await p.connect(host, true); await wait(300);
      const big = numbers(p.all(), 'big');
      const tail = big.length < 700 ? `only ${big.length}` : broken(big.slice(-700), 199_301, 200_000);
      if (tail || !p.rows().includes('big-done')) return fail('newest-output-wrong', tail || p.rows().join('|'));

      ctx.recorder.step('new-shell');
      await line.type('echo the-old-screen\r'); await wait(300); line.cut();
      const { __resetPreviewTapRegistry, findPreviewTerminalsById } = await import('../../../web-terminal/preview-tap-registry.js');
      const old = findPreviewTerminalsById('keeps').map((m) => m.pt); __resetPreviewTapRegistry(); for (const pt of old) pt.stop(); await host.end();
      if (!p.rows().includes('the-old-screen')) return fail('screen-lost-while-down', p.rows().join('|'));
      host = await daemon(); line = await p.connect(host, false); await wait(300); await line.type('echo the-new-shell\r'); await wait(400);
      const seen = p.rows(); const at = (s: string) => seen.indexOf(s);
      if (!(at('the-old-screen') >= 0 && at('the-old-screen') < at('A new shell started here') && at('A new shell started here') < at('the-new-shell'))) return fail('new-shell-not-told-under-the-old-text', seen.join('|'));
      if (seen.filter((r) => r === 'A new shell started here').length !== 1) return fail('told-more-than-once', seen.join('|'));
      line.cut();
      return { ok: true };
    } finally {
      const { __resetPreviewTapRegistry, findPreviewTerminalsById } = await import('../../../web-terminal/preview-tap-registry.js');
      const left = findPreviewTerminalsById('keeps').map((m) => m.pt); __resetPreviewTapRegistry(); for (const pt of left) pt.stop();
      p.core.dispose(); await host.end();
    }
  },
}];
