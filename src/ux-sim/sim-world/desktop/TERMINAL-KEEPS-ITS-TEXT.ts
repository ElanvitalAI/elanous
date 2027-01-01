// TERMINAL-KEEPS-ITS-TEXT — leaving the Terminal page and coming back takes nothing from it (CEO 12-29).
//
// S: a page that opens grows a terminal's place in steps; every step reached the shell, which wrote its line again over the
//    text that stood there. The page got the bare rows of a wide screen into a terminal of 80 columns.
// Q: does the same text stand there again, for a shell and for a full-screen program, and does the shell hear of one size?
// A: a real shell behind the real server counts the sizes it hears of; a page goes away, a new one with a place that grows in
//    the measured steps comes: same rows, same text above, same cursor, and no size at all when the place is as before.
import { readFileSync } from 'node:fs';
import * as acp from '@agentclientprotocol/sdk';
import { GhosttyRuntime, GhosttyTerminalCore } from '../../../../apps/pwa/src/components/terminal/ghostty/core.js';
import { TerminalCatchUp } from '../../../../apps/pwa/src/components/terminal/terminal-catch-up.js';
import { createSettledGrid } from '../../../../apps/pwa/src/components/terminal/terminal-grid.js';
import { parseElanousTermEnvelope } from '../../../acp/elanous-extensions.js';
import { runAcpServer } from '../../../acp/server.js';
import type { AcpConnectionHandler } from '../../../acp/transport/index.js';
import { createInProcessAcpBridge } from '../../../tui-client/acp-transport-local.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const CELL = { width: 8, height: 16 };
const ID = 'keeps-text';

/** One opening of the Terminal page. `steps` = the pixel widths its place has on the way to its size. */
async function openPage(accept: AcpConnectionHandler, cwd: string, steps: readonly number[]) {
  const wasm = readFileSync(new URL('../../../../apps/pwa/public/libghostty/ghostty-vt.wasm', import.meta.url));
  const core = new GhosttyTerminalCore(GhosttyRuntime.fromBytes(wasm), 80, 24);
  let cols = 80; let rows = 24;
  const place = { clientWidth: 0, clientHeight: 480 };
  const grid = createSettledGrid(place, () => {
    cols = Math.floor(place.clientWidth / CELL.width); rows = Math.floor(place.clientHeight / CELL.height);
    core.resize(cols, rows, CELL.width, CELL.height);
  });
  void (async () => { for (const width of steps) { await wait(30); place.clientWidth = width; grid.changed(); } })();
  const bridge = createInProcessAcpBridge(); let on = true;
  const close = async () => { try { await bridge.a.writable.close(); } catch { /* closed */ } };
  void Promise.resolve(accept({ readable: bridge.a.readable, writable: bridge.a.writable, peerId: `page-${Math.random()}`, close } as never)).catch(() => {});
  const catchUp = new TerminalCatchUp((data) => core.write(data)); catchUp.connecting();
  const link = acp.client({ name: 'page' }).onNotification(acp.methods.client.session.update, ({ params }) => {
    const u = params.update as { sessionUpdate: string; content?: { text?: string } };
    const env = on && u.sessionUpdate === 'agent_thought_chunk' ? parseElanousTermEnvelope(u.content?.text ?? '') : null;
    if (env?.method === 'terminalOutput') catchUp.output(env.payload);
  }).connect(acp.ndJsonStream(bridge.b.writable, bridge.b.readable));
  await link.agent.request(acp.methods.agent.initialize, { protocolVersion: 1, clientCapabilities: { _meta: { elanous: { term: { terminalOutput: true, terminalExit: true } } } } });
  const { sessionId } = await link.agent.request(acp.methods.agent.session.new, { cwd, mcpServers: [] });
  const fit = await grid.ready;
  const r = await link.agent.request('terminal/spawn', { sessionId, terminalId: ID, cwd, shell: '/bin/sh', cols, rows, fit, screen: true, replay: true, readUpTo: null }) as { shell: string; at: number; screen?: string; cols: number; rows: number };
  if (r.screen) core.write(r.screen);
  catchUp.goOnFrom({ shell: r.shell, at: r.at });
  const row = () => core.snapshot().rowData.map((line) => line.text.trimEnd());
  return {
    fit, size: `${r.cols}x${r.rows}`, rows: row,
    /** Everything a person sees or can scroll to, and where the cursor is. */
    look() {
      const seen = core.snapshot(); const screen = row(); const bar = core.scrollbar(); const above: string[] = [];
      for (let y = 0; y < bar.offset; y += rows) { core.scrollViewport(-1e6); core.scrollViewport(y); const at = core.scrollbar().offset; row().forEach((text, i) => { if (at + i < bar.offset) above[at + i] = text; }); }
      core.scrollViewport('bottom');
      return JSON.stringify({ above, screen, cursor: [seen.cursorX, seen.cursorY], full: seen.alternateScreen });
    },
    type: (data: string) => link.agent.request('terminal/input', { sessionId, terminalId: ID, data, peerId: 'page' }),
    async until(text: string) { for (let i = 0; i < 300 && !row().some((line) => line.includes(text)); i++) await wait(20); await wait(100); },
    leave() { on = false; grid.dispose(); link.close(); void close(); core.dispose(); },
  };
}

/** The steps measured in the app: the place of one of two terminals beside each other, on the way back to the Terminal page. */
const OPENING = [0, 131, 424, 548, 550];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TERMINAL-KEEPS-ITS-TEXT',
  title: 'Leaving the Terminal page and coming back takes nothing from a terminal',
  async run(ctx) {
    const cwd = ctx.universeRoot; const stop = new AbortController(); let accept!: AcpConnectionHandler; let done!: Promise<unknown>;
    await new Promise<void>((resolve) => {
      done = runAcpServer({ extMethodAllowlist: ['terminal/'], shutdownSignal: stop.signal,
        transportFactory: async (onPeer) => { accept = onPeer; resolve(); return { kind: 'in-process', address: 'keeps-text://', close: async () => {} }; } });
    });
    try {
      ctx.recorder.step('plain-shell');
      let page = await openPage(accept, cwd, OPENING);
      if (!page.fit || page.size !== '68x30') return fail('first-size', `${page.fit} ${page.size}`);
      await page.type("PS1='here> '; n=0; trap 'n=$((n+1)); echo heard-a-size-$n' WINCH; i=0; while [ $i -lt 90 ]; do i=$((i+1)); echo line$i; done; echo a-long-line-$(printf '%090d' 7)-end; printf '\\033[32mgreen\\033[0m '; echo all-there\r");
      await page.until('all-there');
      const before = page.look(); page.leave(); await wait(200);
      if (!before.includes('line1"') || !before.includes('line90')) return fail('nothing-to-keep', before.slice(0, 400));
      page = await openPage(accept, cwd, OPENING); await wait(400);
      const back = page.look();
      if (back !== before) return fail('text-changed', `${before.slice(-700)}\n->\n${back.slice(-700)}`);

      ctx.recorder.step('one-size-when-it-changed');
      page.leave(); page = await openPage(accept, cwd, [0, 131, 424, 800, 960]);
      await page.type('\r'); await page.until('heard-a-size-1'); await wait(300);
      const heard = page.look();
      if (!heard.includes('heard-a-size-1') || heard.includes('heard-a-size-2')) return fail('sizes-heard', heard.slice(-500));

      ctx.recorder.step('full-screen-program');
      await page.type("printf '\\033[?1049h\\033[?1h\\033[?25l\\033[2;5Htop of the program\\033[12;9H\\033[7mmid\\144le\\033[0m'; read x; printf '\\033[?25h\\033[?1l\\033[?1049l'\r");
      await page.until('middle');
      const program = page.look(); page.leave(); await wait(200);
      page = await openPage(accept, cwd, [0, 131, 960]); await wait(300);
      const again = page.look();
      if (!program.includes('"full":true') || again !== program) return fail('program-changed', `${program.slice(-500)}\n->\n${again.slice(-500)}`);
      await page.type('\r'); await page.until('here> ');
      const after = page.look();
      if (!after.includes('"full":false') || !after.includes('all-there') || after.includes('middle')) return fail('screen-under-the-program', after.slice(-500));

      ctx.recorder.step('nobody-sees-it');
      page.leave(); page = await openPage(accept, cwd, []);
      if (page.fit || page.size !== '120x30') return fail('a-hidden-page-changed-the-size', `${page.fit} ${page.size}`);
      page.leave();
      return { ok: true };
    } finally {
      const { __resetPreviewTapRegistry, findPreviewTerminalsById } = await import('../../../web-terminal/preview-tap-registry.js');
      const left = findPreviewTerminalsById(ID).map((m) => m.pt); __resetPreviewTapRegistry(); for (const pt of left) pt.stop();
      stop.abort(); await done;
    }
  },
}];
