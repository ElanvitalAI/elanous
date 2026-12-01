// ELS-HQ-ACTING-BATON (seat-state/OP/orders/OP-ACTING-BATON-1123.md):
// Full 1-cycle OP-restart acceptance test in an isolated synthetic universe:
//   ① els baton hand/return/take/status + baton.json + baton-audit.jsonl
//   ② Acting seat (TC) exercises OP-equivalent server authority while active; unauthorized seat refused fail-closed
//   ③ OP-bound mail, approval requests, and alerts copy to acting seat while originals remain in OP's inbox
//   ④ Sidebar displays `⭐ OP → TC acting` and `[OP 대행]` while active and clears both on return/take/expiry
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readActiveBaton } from './baton.js';
import { requestEls } from './client.js';
import { processIdentity } from './peer-seat.js';
import { AUTH_OWNER_TOKEN_ENV, AUTH_PANE_TOKEN_ENV } from './server-auth.js';
import { elsSocketPath, startElsServer, type ElsRequest } from './server.js';
import { layoutSpaceList, type SpaceTabRow } from './space-tabs-view.js';
import { MsgStore } from '../msg/msg-store.js';

const SIDEBAR_ROWS: readonly SpaceTabRow[] = [
  { pane: 'op-1', wsId: 'ws-op', workspace: 'OP', title: 'OP', state: 'idle', role: 'coordinator', seat: 'OP', cwd: '/hq/seats/OP' },
  { pane: 'tc-1', wsId: 'ws-tc', workspace: 'TC', title: 'TC', state: 'working', role: 'coordinator', seat: 'TC', cwd: '/hq/seats/TC' },
];

test.skipIf(process.platform !== 'darwin')('ELS-HQ-ACTING-BATON full OP-restart cycle: authority, mail copy, sidebar badges, return/take, audit', async () => {
  // Real peer identity requires a controlling tty, including in headless pregate.
  if (!process.env.ELS_HQ_BATON_CYCLE_TTY) {
    const child = Bun.spawn(
      ['/usr/bin/script', '-q', '/dev/null', process.execPath, 'test', import.meta.path, '-t', 'ELS-HQ-ACTING-BATON full OP-restart cycle'],
      { env: { ...process.env, ELS_HQ_BATON_CYCLE_TTY: '1', NO_COLOR: '1' }, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
    );
    const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    expect({ code, output: out + err }).toMatchObject({ code: 0, output: expect.stringContaining('1 pass') });
    return;
  }

  const root = mkdtempSync(join(tmpdir(), 'els-hq-baton-cycle-'));
  const elsDir = join(root, 'els');
  // Source: fixed synthetic epoch for deterministic TTL + expiry checks.
  let now = 1_800_000_000_000;
  let peer = 'OP';
  let tcToken = '';
  const identity = processIdentity(process.pid);
  expect(identity).toBeDefined();

  const envKeys = [AUTH_PANE_TOKEN_ENV, AUTH_OWNER_TOKEN_ENV, 'ELANOUS_ELS_RUNTIME_TOKEN_FILE'] as const;
  const savedEnv = envKeys.map(key => process.env[key]);

  const started = await startElsServer({
    stateRoot: root,
    now: () => now,
    seatLookup: async () => ({ pane: 'cycle-peer', seat: peer }),
    spawn: (_c, _d, _t, env) => {
      tcToken = env[AUTH_PANE_TOKEN_ENV]!;
      return {
        id: env.ELANOUS_ELS_PANE!,
        pid: process.pid,
        processBinding: { pid: process.pid, start: identity!.start, generation: 'hq-baton-cycle' },
        isAlive: () => true,
        write: () => {},
        renderScreen: async () => '',
        onExit: () => {},
        kill: () => {},
      };
    },
  });
  if ('exitCode' in started) throw new Error(started.message);

  const store = new MsgStore(join(root, 'messages.db'), {
    now: () => new Date(now),
    batonDir: elsDir,
  });

  try {
    for (const key of envKeys) delete process.env[key];
    const socket = elsSocketPath(root);
    // Source: local unix-socket RPC timeout inside synthetic test.
    const RPC_TIMEOUT_MS = 10_000;
    const ask = (request: ElsRequest, credential?: string) => requestEls(socket, request, RPC_TIMEOUT_MS, credential);

    const made = started.core.newPane({
      ws: 'TC',
      cwd: root,
      command: ['sh'],
      ownerSeat: 'TC',
      parent: { kind: 'hand', seat: 'TC', workspaces: ['TC'] },
    });
    expect(made.exitCode).toBe(0);

    const opOnlyDecision: ElsRequest = { op: 'coordinator', ws: 'TC' };
    // Source: 30-minute manual hand lease from OP-ACTING-BATON-1123.md example (`--ttl 30m`).
    const THIRTY_MIN_MS = 30 * 60 * 1000;
    const handReq: ElsRequest = { op: 'baton', action: 'hand', owner: 'OP', acting: 'TC', reason: 'OP restart cycle', ttlMs: THIRTY_MIN_MS };

    // Phase 0: Baseline — no baton active
    expect(readActiveBaton(elsDir, now)).toBeNull();
    const baselineSidebar = layoutSpaceList(SIDEBAR_ROWS, 'op-1', 64, 20, '/hq', 0, [], undefined, 'grouped', readActiveBaton(elsDir, now)?.acting);
    expect(baselineSidebar.lines.join('\n')).not.toContain('→ TC acting');
    expect(baselineSidebar.lines.join('\n')).not.toContain('[OP 대행]');
    peer = 'TC';
    expect((await ask(opOnlyDecision, tcToken)).exitCode).toBe(1);
    store.post({ from: 'DSP', to: 'OP', body: 'pre-hand msg' });
    expect(store.list('TC')).toHaveLength(0);

    // Phase 1: OP hands baton to TC for restart
    peer = 'OP';
    const handed = await ask(handReq);
    expect(handed.exitCode, handed.message).toBe(0);
    const liveBaton = readActiveBaton(elsDir, now);
    expect(liveBaton?.owner).toBe('OP');
    expect(liveBaton?.acting).toBe('TC');

    // Sidebar displays both `⭐ OP → TC acting` and `[OP 대행]`
    const actingSidebar = layoutSpaceList(SIDEBAR_ROWS, 'op-1', 64, 20, '/hq', 0, [], undefined, 'grouped', liveBaton?.acting);
    const actingText = actingSidebar.lines.join('\n');
    expect(actingText).toContain('⭐ OP → TC acting');
    expect(actingText).toContain('[OP 대행]');

    // Acting TC exercises OP-only authority while unauthorized JUD is refused fail-closed
    peer = 'TC';
    expect((await ask(opOnlyDecision, tcToken)).exitCode).toBe(0);
    peer = 'JUD';
    expect((await ask({ op: 'baton', action: 'return', owner: 'OP', handoff: 'hijack' }, tcToken)).exitCode).toBe(1);

    // Phase 2: OP mail, approval request, and alert copy to TC while originals stay in OP inbox
    const m1 = store.post({ from: 'DSP', to: 'OP', body: 'PR #999 ready for review' });
    const m2 = store.post({ from: 'JUD', to: 'OP', body: 'Approve 0.4.8 release gate', kind: 'request', needsAck: true, priority: 1 });
    const m3 = store.post({ from: 'RES', to: 'OP', body: 'pregate worker queue alert', kind: 'alert', needsAck: true, priority: 1 });
    // Anti-echo: TC's own report to OP does not echo back to TC
    store.post({ from: 'TC', to: 'OP', body: 'TC acting checkpoint' });

    const opMsgs = store.list('OP');
    expect(opMsgs.map(m => m.id)).toContain(m1.id);
    expect(opMsgs.map(m => m.id)).toContain(m2.id);
    expect(opMsgs.map(m => m.id)).toContain(m3.id);

    const tcCopies = store.list('TC');
    expect(tcCopies).toHaveLength(3);
    expect(tcCopies.map(m => m.replyTo)).toEqual([m1.id, m2.id, m3.id]);
    expect(tcCopies[0]?.body).toContain(`[OP 대행 사본 · 원문 #${m1.id} → OP]`);
    expect(tcCopies[1]?.needsAck).toBe(true);
    expect(tcCopies[2]?.kind).toBe('alert');

    // Phase 3: TC returns baton with handoff memo → authority, badges, and mail copy stop
    peer = 'TC';
    const returned = await ask({ op: 'baton', action: 'return', owner: 'OP', handoff: 'handled #1-#3, no pending blockers' }, tcToken);
    expect(returned.exitCode, returned.message).toBe(0);
    expect(readActiveBaton(elsDir, now)).toBeNull();
    expect((await ask(opOnlyDecision, tcToken)).exitCode).toBe(1);

    const restoredSidebar = layoutSpaceList(SIDEBAR_ROWS, 'op-1', 64, 20, '/hq', 0, [], undefined, 'grouped', readActiveBaton(elsDir, now)?.acting);
    expect(restoredSidebar.lines.join('\n')).not.toContain('→ TC acting');
    expect(restoredSidebar.lines.join('\n')).not.toContain('[OP 대행]');

    store.post({ from: 'DSP', to: 'OP', body: 'post-return msg' });
    expect(store.list('TC')).toHaveLength(3);

    // Phase 4: Re-hand and OP takes baton back with handoff memo
    peer = 'OP';
    expect((await ask(handReq)).exitCode).toBe(0);
    expect((await ask({ op: 'baton', action: 'take', owner: 'OP', handoff: 'OP back on new build' })).exitCode).toBe(0);
    expect(readActiveBaton(elsDir, now)).toBeNull();
    store.post({ from: 'DSP', to: 'OP', body: 'post-take msg' });
    expect(store.list('TC')).toHaveLength(3);

    // Phase 5: Audit log records all 4 transitions with handoff memos
    const audit = readFileSync(join(elsDir, 'baton-audit.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map(line => JSON.parse(line) as { action: string; actor: string; handoff?: string });
    expect(audit.map(e => [e.action, e.actor])).toEqual([
      ['hand', 'OP'],
      ['return', 'TC'],
      ['hand', 'OP'],
      ['take', 'OP'],
    ]);
    expect(audit[1]?.handoff).toBe('handled #1-#3, no pending blockers');
    expect(audit[3]?.handoff).toBe('OP back on new build');
  } finally {
    store.close();
    try {
      await started.close();
    } finally {
      for (const [i, key] of envKeys.entries()) {
        if (savedEnv[i] === undefined) delete process.env[key];
        else process.env[key] = savedEnv[i];
      }
      rmSync(root, { recursive: true, force: true });
    }
  }
}, 30_000);
