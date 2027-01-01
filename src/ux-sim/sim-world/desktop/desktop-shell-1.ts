import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createConnection } from 'node:net';
import { attachEls } from '../../../els/attach-client.js';
import { cardHitlAsk, heldLineTitle } from '../../../els/card-hitl.js';
import { requestEls } from '../../../els/client.js';
import { audit } from '../../../els/control.js';
import { createFederation } from '../../../els/federation.js';
import { createControlledBackend, createSocketBackend } from '../../../els/mcp-serve.js';
import { approvalCardDir, FileApprovalCardStore } from '../../../hitl/store.js';
import { createElsAgentsRoute } from '../../../nexus/api/els-agents-route.js';
import type { ElsPty } from '../../../els/core.js';
import { elsSocketPath, startElsServer } from '../../../els/server.js';
import { GhosttyRuntime, GhosttyTerminalCore } from '../../../../apps/pwa/src/components/terminal/ghostty/core';
import { renderGhosttyFrame, type GhosttyCanvas } from '../../../../apps/pwa/src/components/terminal/ghostty/renderer';
import { probeDaemon } from '../../../desktop/daemon-health.js';
import { RouteRecovery } from '../../../desktop/route-recovery.js';
import { shortSocketDir } from '../../world.js';
import type { SimWorldScenario } from '../types.js';

async function waitFor(predicate: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${label}`);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

async function observeStream(root: string, runtime: GhosttyRuntime) {
  let listener: ((data: string) => void) | undefined;
  const writes: string[] = [];
  const sizes: Array<{ cols: number; rows: number }> = [];
  const pty: ElsPty = {
    id: 'desktop-shell-pty', isAlive: () => true,
    write: data => { writes.push(data); }, resize: (cols, rows) => { sizes.push({ cols, rows }); },
    renderScreen: async () => '[screen 80x24 scrolled-back=0]\n',
    onExit: () => {}, kill: () => {},
    onOutput: cb => { listener = cb; return { dispose: () => { if (listener === cb) listener = undefined; } }; },
  };
  const priorTmp = process.env.TMPDIR;
  if (process.platform === 'darwin' && priorTmp?.includes('/simkit/')) process.env.TMPDIR = priorTmp.slice(0, priorTmp.indexOf('/simkit/'));
  let socketDir: ReturnType<typeof shortSocketDir>;
  try { socketDir = shortSocketDir(root, 'desk-shell'); }
  finally { if (priorTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = priorTmp; }
  const stateRoot = join(socketDir.dir, 'e');
  const cleanup = () => { try { rmSync(socketDir.dir, { recursive: true, force: true }); } finally { socketDir.close(); } };
  let server: Awaited<ReturnType<typeof startElsServer>>;
  try {
    mkdirSync(stateRoot, { recursive: true });
    server = await startElsServer({ stateRoot, stall: false, spawn: () => pty });
    if ('exitCode' in server) throw new Error(`els start: ${server.message}`);
  } catch (error) { cleanup(); throw error; }
  const viewers: Array<{ core: GhosttyTerminalCore; attached: ReturnType<typeof attachEls> }> = [];
  try {
    const created = server.core.newPane({ ws: 'DESK', cwd: root, command: ['sh'] });
    if (created.exitCode !== 0) throw new Error(`new pane: ${created.message}`);
    const pane = (JSON.parse(created.message) as { pane: string }).pane;
    const viewer = (cols = 20, rows = 4) => {
      const core = new GhosttyTerminalCore(runtime, cols, rows);
      const state = { snapshots: 0, offset: -1, end: '', chunks: [] as Array<{ offset: number; endOffset: number }> };
      const attached = attachEls(elsSocketPath(stateRoot), pane, { cols, rows }, {
        onFrame: () => {}, onEnd: (_code, reason) => { state.end = reason; },
        onSnapshot: snap => { state.snapshots++; state.offset = snap.offset; core.resetAndWrite(new Uint8Array(snap.bytes)); },
        onBytes: chunk => { state.chunks.push({ offset: chunk.offset, endOffset: chunk.endOffset }); core.write(new Uint8Array(chunk.data)); },
      }, { byteStream: true, byteAck: true });
      viewers.push({ core, attached });
      return { core, state, attached };
    };
    const first = viewer();
    await waitFor(() => first.state.snapshots === 1 || first.state.end !== '', 'first snapshot');
    if (first.state.end) throw new Error(`first attach: ${first.state.end}`);
    listener?.('one\r\n');
    await waitFor(() => first.core.snapshot().rowData[0]?.text === 'one', 'first output');
    first.attached.detach();
    listener?.('two\r\n');
    const second = viewer();
    await waitFor(() => second.state.snapshots === 1, 'reconnection snapshot');
    const restored = second.core.snapshot().rowData.map(row => row.text);
    const snapshotEnd = second.state.offset;
    listener?.('three');
    await waitFor(() => second.core.snapshot().rowData[2]?.text === 'three', 'following bytes');
    const reconnect = JSON.stringify(restored) === JSON.stringify(['one', 'two', '', ''])
      && second.state.snapshots === 1 && second.state.chunks[0]?.offset === snapshotEnd
      && second.state.chunks.every((c, i, all) => i === 0 || c.offset === all[i - 1]!.endOffset);
    const third = viewer(30, 6);
    await waitFor(() => third.state.snapshots === 1, 'second viewer snapshot');
    listener?.('\r\nfour');
    await waitFor(() => second.core.snapshot().rowData[3]?.text === 'four' && third.core.snapshot().rowData[3]?.text === 'four', 'both viewers');
    const twoViewers = JSON.stringify(second.core.snapshot().rowData.map(r => r.text)) === JSON.stringify(['one', 'two', 'three', 'four'])
      && JSON.stringify(third.core.snapshot().rowData.map(r => r.text)) === JSON.stringify(['one', 'two', 'three', 'four', '', '']);
    const path = elsSocketPath(stateRoot);
    const stateDir = dirname(path);
    writeFileSync(join(stateDir, 'control-allow.json'), JSON.stringify({ rules: [{ principal: 'mcp-stdio:scene8', workspace: '*', pane: '*', actions: ['do', 'read', 'status'] }] }));
    const store = new FileApprovalCardStore(approvalCardDir(root));
    const door = createControlledBackend({ stateDir, inner: createSocketBackend(path),
      lookup: async ref => ref === pane ? { workspace: 'DESK', pane, shell: true } : undefined,
      hitl: cardHitlAsk({ store, ttlMs: 60000, title: heldLineTitle, pollMs: 10 }) });
    const route = createElsAgentsRoute({
      list: () => createFederation({ localHost: 'scene8', registry: { hosts: [], rejected: [] }, askLocal: request => requestEls(path, request), fetchJson: async () => { throw new Error('no remote host'); } }).list(),
      stop: async () => { throw new Error('stop is not part of this scene'); }, refuse: entry => audit(stateDir, entry), cards: store,
    });
    const sent = door.do({ kind: 'mcp-stdio', id: 'mcp-stdio:scene8' }, pane, 'rm -rf build');
    let approvals: Array<{ approvalId?: string; title?: string }> = [];
    const deadline = Date.now() + 5000;
    while (approvals.length === 0 && Date.now() < deadline) {
      const listing = (await route.list()).body as { agents: Array<{ pane: string; actions: Array<{ kind: string; via?: string; approvalId?: string; title?: string }> }> };
      approvals = listing.agents.flatMap(row => row.pane === pane ? row.actions.filter(action => action.kind === 'approve' && action.via === 'card') : []);
      if (!approvals.length) await new Promise(resolve => setTimeout(resolve, 10));
    }
    if (approvals.length !== 1 || !approvals[0]!.approvalId) throw new Error('expected one approval on the Agents row');
    const approvalId = approvals[0]!.approvalId;
    const held = writes.length === 0 && approvals[0]!.title === 'Run: rm -rf build';
    const answered = await route.answer({ pane, approvalId, decision: 'approve' }, 'owner-bearer');
    const executed = await sent;
    const again = await route.answer({ pane, approvalId, decision: 'reject' }, 'owner-bearer');
    const auditText = readFileSync(join(stateDir, 'control-audit.jsonl'), 'utf8');
    const auditRows = auditText.trim().split('\n').map(line => JSON.parse(line) as { action?: string; result?: string; danger?: string });
    const executedAudit = auditRows.filter(row => row.action === 'do' && row.result === 'executed' && row.danger === 'approved').length;
    const approval = held && answered.status === 200 && executed.exitCode === 0 && writes.join('') === '⇢ mcp-stdio:scene8 · rm -rf build\r'
      && again.status === 409 && store.answerOf(approvalId)?.approved === true && executedAudit === 1;
    const approvalObservation = { held, status: answered.status, exitCode: executed.exitCode, writes: writes.join(''), secondStatus: again.status, approved: store.answerOf(approvalId)?.approved, executedAudit };
    third.attached.input('x');
    await waitFor(() => writes.includes('x'), 'large viewer input');
    const actualSize = sizes.at(-1);
    const smallerViewerSize = actualSize?.cols === 20 && actualSize.rows === 4;
    for (const view of viewers) view.attached.detach();
    const frames: Array<{ type?: string; seq: number; offset: number; endOffset: number; data: string }> = [];
    const socket = createConnection(path);
    let pending = '';
    socket.on('data', (chunk: Buffer) => {
      pending += chunk.toString('utf8');
      let end: number;
      while ((end = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, end); pending = pending.slice(end + 1);
        if (line) frames.push(JSON.parse(line));
      }
    });
    const send = (value: object) => socket.write(`${JSON.stringify(value)}\n`);
    const bytes = () => frames.filter(frame => frame.type === 'pty-bytes');
    let fastSnapshots = 0;
    const fastBytes: Buffer[] = [];
    const fast = attachEls(path, pane, { cols: 20, rows: 4 }, {
      onFrame: () => {}, onEnd: () => {}, onSnapshot: () => { fastSnapshots++; },
      onBytes: chunk => { fastBytes.push(chunk.data); },
    }, { byteStream: true, byteAck: true });
    try {
      const token = readFileSync(join(dirname(path), 'owner-token'), 'utf8').trim();
      send({ op: 'auth', token, pid: process.pid });
      send({ op: 'attach', pane, cols: 20, rows: 4, byteStream: true, byteAck: true });
      await waitFor(() => fastSnapshots === 1 && frames.some(frame => frame.type === 'pty-snapshot'), 'ack viewers');
      listener?.('z'.repeat(150000));
      await waitFor(() => bytes().length === 1, 'ack window full');
      await waitFor(() => fastBytes.reduce((sum, b) => sum + b.length, 0) === 150000, 'fast viewer progresses independently');
      const firstBytes = Buffer.from(bytes()[0]!.data, 'base64').length;
      const held = bytes().length === 1 && firstBytes === 65536;
      send({ op: 'byte-ack', seq: bytes()[0]!.seq });
      await waitFor(() => bytes().length === 2, 'ack releases second slice');
      send({ op: 'byte-ack', seq: bytes()[1]!.seq });
      await waitFor(() => bytes().length === 3, 'ack releases final slice');
      const all = bytes();
      const byteLimit = held && all.every((frame, i) => i === 0 || frame.offset === all[i - 1]!.endOffset)
        && Buffer.concat(all.map(frame => Buffer.from(frame.data, 'base64'))).toString() === 'z'.repeat(150000)
        && Buffer.concat(fastBytes).toString() === 'z'.repeat(150000);
      send({ op: 'byte-ack', seq: all[2]!.seq });
      for (let i = 0; i < 30; i++) listener?.('a'.repeat(1024));
      await waitFor(() => bytes().length >= 11, 'eight-chunk window');
      await waitFor(() => fastBytes.reduce((sum, b) => sum + b.length, 0) === 180720, 'fast viewer after chunk limit');
      const chunkLimit = bytes().length === 11;
      return { reconnect, twoViewers, smallerViewerSize, actualSize, approval, approvalObservation, ack: byteLimit && chunkLimit };
    } finally { fast.detach(); socket.destroy(); }
  } finally {
    for (const view of viewers) { view.attached.detach(); view.core.dispose(); }
    try { await server.close(); } finally { cleanup(); }
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-SHELL-1',
  title: 'Desktop shell terminal and PTY satisfy eight acceptance scenarios',
  async run(ctx) {
    const wasm = readFileSync(resolve(import.meta.dir, '../../../../apps/pwa/public/libghostty/ghostty-vt.wasm'));
    const runtime = GhosttyRuntime.fromBytes(wasm);
    const terminal = new GhosttyTerminalCore(runtime, 12, 4);
    try {
      terminal.write('\x1b[31mR\x1b[0m\x1b[1mB\x1b[0m한x\r\n\x1b[7mI\x1b[0m\x1b[42mG\x1b[0m');
      const grid = terminal.snapshot();
      const cells = grid.rowData[0]!.cells;
      const gridOk = JSON.stringify(grid.rowData.map(row => row.text)) === JSON.stringify(['RB한x', 'IG', '', ''])
        && cells[0]!.foreground.r === 204 && cells[0]!.foreground.g === 102 && cells[0]!.foreground.b === 102
        && cells[1]!.bold === true && cells[2]!.wide === 1 && cells[3]!.wide === 2
        && grid.rowData[1]!.cells[0]!.inverse === true;
      terminal.write('\x1b[?1049h\x1b[HALT');
      const alternate = terminal.snapshot().rowData.map(row => row.text);
      terminal.write('\x1b[?1049l');
      const restored = terminal.snapshot().rowData.map(row => row.text);
      const alternateOk = JSON.stringify(alternate) === JSON.stringify(['ALT', '', '', ''])
        && JSON.stringify(restored) === JSON.stringify(['RB한x', 'IG', '', '']);
      ctx.recorder.event('desktop-shell.grid', { ok: gridOk && alternateOk, rows: grid.rowData.map(row => row.text), alternate, restored });
      if (!gridOk || !alternateOk) return { ok: false, reason: 'grid mismatch', diff: 'libghostty grid or attributes differ from literal expectations' };
    } finally {
      terminal.dispose();
    }
    const canvasTerminal = new GhosttyTerminalCore(runtime, 6, 2);
    try {
      canvasTerminal.write('\x1b[1;42mA\x1b[0m한');
      const calls: string[] = [];
      const canvas: GhosttyCanvas = {
        fillStyle: '', font: '', textBaseline: 'alphabetic',
        fillRect: (x, y, w, h) => { calls.push(`rect ${String(canvas.fillStyle)} ${x},${y},${w},${h}`); },
        fillText: (text, x, y) => { calls.push(`text ${canvas.font} ${String(canvas.fillStyle)} ${text} ${x},${y}`); },
      };
      renderGhosttyFrame(canvas, canvasTerminal.snapshot(), { cellWidth: 10, cellHeight: 20, fontFamily: 'mono', fontSize: 16, baseline: 15 });
      const expected = ['rect rgb(0,0,0) 0,0,60,40', 'rect rgb(181,189,104) 0,0,10,20',
        'text bold 16px mono rgb(255,255,255) A 0,15', 'text 16px mono rgb(255,255,255) 한 10,15',
        'rect rgb(255,255,255) 30,18,10,2'];
      const ok = JSON.stringify(calls) === JSON.stringify(expected);
      ctx.recorder.event('desktop-shell.canvas', { calls, ok });
      if (!ok) return { ok: false, reason: 'canvas mismatch', diff: 'Canvas calls differ from literal expectations' };
    } finally { canvasTerminal.dispose(); }
    const stream = await observeStream(ctx.universeRoot, runtime);
    ctx.recorder.event('desktop-shell.stream', stream);
    if (!stream.reconnect || !stream.twoViewers || !stream.ack) return { ok: false, reason: 'stream mismatch', diff: 'snapshot, ACK or two-viewer output differs from literal expectations' };
    const route = new RouteRecovery('/app/chat');
    route.requested('/app/term?tab=2#view');
    let online = true;
    const requests: string[] = [];
    const fetchImpl = async (url: string) => {
      requests.push(url);
      if (!online) throw new Error('daemon offline');
      return Response.json({ ok: true, nexusVersion: 'fixture' });
    };
    const probe = () => probeDaemon({ baseUrl: 'http://127.0.0.1:1234', fetchImpl });
    const before = await probe();
    online = false;
    const down = await probe();
    online = true;
    const after = await probe();
    const recovery = before.state === 'up' && down.state === 'down' && after.state === 'up'
      && route.current() === '/app/term?tab=2#view'
      && requests.length === 3 && requests.every(url => url === 'http://127.0.0.1:1234/v1/health');
    ctx.recorder.event('desktop-shell.daemon-probe', { before: before.state, down: down.state, after: after.state, route: route.current(), ok: recovery });
    if (!recovery) return { ok: false, reason: 'daemon probe mismatch', diff: 'daemon probe or retained route differs from literal expectations' };
    const repoRoot = resolve(import.meta.dir, '../../../..');
    const manifestPaths = ['apps/pwa/package.json', 'apps/desktop/package.json'];
    const directXterm = manifestPaths.flatMap(path => {
      const manifest = JSON.parse(readFileSync(join(repoRoot, path), 'utf8')) as Record<string, Record<string, string>>;
      return ['dependencies', 'devDependencies', 'optionalDependencies'].flatMap(section =>
        Object.keys(manifest[section] ?? {}).filter(name => name === 'xterm' || name.startsWith('@xterm/')).map(name => `${path}:${name}`));
    });
    const pwaLock = JSON.parse(readFileSync(join(repoRoot, 'apps/pwa/package-lock.json'), 'utf8')) as { packages: Record<string, unknown> };
    const lockXterm = Object.keys(pwaLock.packages).filter(name => /(?:^|\/)node_modules\/(?:@xterm\/|xterm(?:\/|$))/.test(name));
    const bunLockXterm = /"(?:@xterm\/[^" ]+|xterm)"/.test(readFileSync(join(repoRoot, 'apps/pwa/bun.lock'), 'utf8'));
    const dependencyOk = directXterm.length === 0 && lockXterm.length === 0 && !bunLockXterm;
    ctx.recorder.event('desktop-shell.dependencies', { directXterm, lockXterm, bunLockXterm, ok: dependencyOk });
    if (!dependencyOk) return { ok: false, reason: 'xterm dependency present', diff: 'desktop/PWA manifests or PWA lockfile contain xterm' };
    const versionFile = readFileSync(join(repoRoot, 'apps/pwa/public/libghostty/VERSION'), 'utf8').trim();
    const abiVersionOk = runtime.version === '1.0.2' && versionFile === '1.0.2';
    ctx.recorder.event('desktop-shell.abi-version', { abi: runtime.version, versionFile, ok: abiVersionOk });
    if (!abiVersionOk) return { ok: false, reason: 'libghostty ABI version mismatch', diff: 'expected ABI and VERSION 1.0.2' };
    ctx.recorder.event('desktop-shell.unmeasured', { scenarios: ['reproducible-build', 'electron-grid', 'daemon-window-and-export', 'no-new-process-or-toggle', 's-scale-window'] });
    if (!stream.approval) return { ok: false, reason: 'approval mismatch', diff: 'approval, command delivery or execution audit differs from literal expectations' };
    if (!stream.smallerViewerSize) return { ok: false, reason: 'two viewers do not retain the smaller terminal size', diff: 'expected 20x4 after larger viewer input' };
    return { ok: false, reason: 'remaining scenarios unmeasured', diff: 'remaining scenarios unmeasured' };
  },
}];
