// SIM-WORLD supervisors · ELS-CLAUDE-OP-PANE-PROOF (0.4.3 P0 · TC)
// Proves Claude OP (outside any els pane) executes close-tab, rename, and input-line over the real els socket
// with OP parity via proxy grant OR control-allow CLAUDE-OP principal, while unverified stale-token callers remain refused.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { dirname, join } from 'node:path';
import type { ElsPty } from '../../../els/core.js';
import { AUTH_PANE_TOKEN_ENV } from '../../../els/server-auth.js';
import { elsSocketPath, startElsServer, type MasterPeerVerifier } from '../../../els/server.js';
import { simWorldUnixSocketDir } from '../../world.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

const askRaw = (root: string, request: object, authLine?: object): Promise<{ exitCode: number; message: string }> =>
  new Promise((resolve, reject) => {
    const socket = createConnection(elsSocketPath(root));
    let data = '';
    socket.on('connect', () => {
      if (authLine) socket.write(`${JSON.stringify(authLine)}\n`);
      socket.write(`${JSON.stringify(request)}\n`);
    });
    socket.on('data', (chunk) => { data += chunk.toString(); });
    socket.on('end', () => resolve(JSON.parse(data.split('\n').filter(Boolean).pop()!) as { exitCode: number; message: string }));
    socket.on('error', reject);
  });

async function runCase(root: string, opts: { master: MasterPeerVerifier; controlAllow?: unknown; seatLookup?: () => { seat: string; pane: string } }) {
  mkdirSync(dirname(elsSocketPath(root)), { recursive: true });
  if (opts.controlAllow) {
    writeFileSync(join(dirname(elsSocketPath(root)), 'control-allow.json'), JSON.stringify(opts.controlAllow));
  }
  let n = 0;
  const fake = (env: Readonly<Record<string, string>>): ElsPty => {
    void env[AUTH_PANE_TOKEN_ENV];
    n += 1;
    return { id: `pty_${n}`, isAlive: () => true, write: () => {}, renderScreen: async () => '', onExit: () => {}, kill: () => {} };
  };
  const srv = await startElsServer({
    stateRoot: root,
    spawn: (_c, _w, _t, env) => fake(env),
    claudeOpMasterPeer: opts.master,
    ...(opts.seatLookup ? { seatLookup: opts.seatLookup } : {}),
  });
  if ('exitCode' in srv) throw new Error(srv.message);
  try {
    const created = await askRaw(root, { op: 'new', ws: 'HQ', cwd: '/tmp', command: ['sh'], title: 'ScratchTab' });
    if (created.exitCode !== 0) throw new Error(`new failed: ${created.message}`);
    const ls = JSON.parse((await askRaw(root, { op: 'ls' })).message) as { tabs: Array<{ id: string }>; panes: Array<{ pane: string }> };
    const tabId = ls.tabs[0]!.id;
    const paneId = ls.panes[0]!.pane;
    const stale = { op: 'auth', token: 'a'.repeat(48) };
    const rename = await askRaw(root, { op: 'rename', kind: 'tab', id: tabId, name: 'Renamed' }, stale);
    const input = await askRaw(root, { op: 'input-line', pane: paneId, text: 'echo hi', from: 'CLAUDE-OP' }, stale);
    const close = await askRaw(root, { op: 'close-tab', tab: tabId }, stale);
    return { rename, input, close };
  } finally {
    await srv.close();
  }
}

async function sceneElsClaudeOpPaneProof(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  // The els unix socket must bind inside a simWorldUnixSocketDir dir so the darwin network-zero sandbox
  // re-allows it (same contract as ELN-TUI-ELSCONTROL-TOOL); a /tmp/sim-els-cop-* dir is denied there.
  const base = simWorldUnixSocketDir(`els-cop-s${seed}`);

  // 1. Proxy grant proof (even with externalLookup reporting OP seat)
  const r1 = await runCase(join(base, 'g'), {
    master: () => ({ grantId: `grant-seed-${seed}`, live: () => true }),
    seatLookup: () => ({ seat: 'OP', pane: 'pn-ext' }),
  });
  if (r1.rename.exitCode !== 0 || r1.input.exitCode !== 0 || r1.close.exitCode !== 0) {
    return fail('proxy-proof-failed', `seed ${seed}: ${JSON.stringify(r1)}`);
  }

  // 2. control-allow explicit CLAUDE-OP principal proof
  const r2 = await runCase(join(base, 'a'), {
    master: () => undefined,
    controlAllow: { rules: [{ principal: 'CLAUDE-OP', workspace: '*', pane: '*', actions: ['close', 'input', 'rename'] }] },
  });
  if (r2.rename.exitCode !== 0 || r2.input.exitCode !== 0 || r2.close.exitCode !== 0) {
    return fail('control-allow-proof-failed', `seed ${seed}: ${JSON.stringify(r2)}`);
  }

  // 3. Unverified stale-token caller stays refused on close-tab
  const r3 = await runCase(join(base, 'u'), { master: () => undefined });
  if (r3.close.exitCode !== 1 || !r3.close.message.includes('could not be proven')) {
    return fail('unverified-not-refused', `seed ${seed}: ${JSON.stringify(r3.close)}`);
  }

  ctx.recorder.event('sup:els-claude-op-pane-proof', { seed, proxyOk: true, allowOk: true, unverifiedRefused: true });
  rmSync(base, { recursive: true, force: true });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'ELS-CLAUDE-OP-PANE-PROOF',
    title: 'ELS-CLAUDE-OP-PANE-PROOF: Claude OP proves OP-equal close-tab/rename/input via proxy grant or control-allow CLAUDE-OP while unverified stays refused',
    run: sceneElsClaudeOpPaneProof,
  },
];
