// MAIL-DEAD-ADDRESS-GUARD sim seeds (CEO 11-29 16:0x «RES 가 없지 않나요?») — the real `msg post` CLI and the real MsgStore
// with an address book built from literal rows (synthetic addresses · never the live table), the real fed snapshot rule
// and the real case ledger inside the universe. Expected values are literals.
import { join } from 'node:path';
import { Command } from 'commander';
import { registerMsgCommands } from '../../../cli/msg-cli.js';
import { buildFedSnapshot, type FedSources } from '../../../fed-observe/snapshot.js';
import { readCases } from '../../../kit/case-ledger/index.js';
import { syncWaitingCases, WAITING_CASE_DOMAIN } from '../../../fed-state/waiting-missing.js';
import { mailAddressBookFrom, type MailAddressBook } from '../../../kit/mail-door/addresses.js';
import { MsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

const BOOK: MailAddressBook = mailAddressBookFrom({
  fallback: 'SIM-HQ',
  addresses: {
    'SIM-DEAD-BOX': { answer: 'none', guide: 'SIM-DEAD-BOX 자리는 없다 — 영수는 도구가 만든다 · 자원 결정은 SIM-KEEPER 루프', automation: 'SIM-KEEPER' },
    'SIM-OLD-LOOP': { forward: 'SIM-OWNER' },
  },
});

function universe(ctx: SimWorldScenarioContext) {
  const msgPath = join(ctx.universeRoot, 'messages.db');
  const stderr: string[] = [];
  const exits: number[] = [];
  const program = new Command();
  registerMsgCommands(program, {
    openStore: () => new MsgStore(msgPath, { addressBook: BOOK }),
    out: { log: () => {}, error: (line) => { stderr.push(line); } },
    readStdin: async () => '',
    setExitCode: (code) => { exits.push(code); },
    registerLogSink: async () => undefined,
    wake: async (address, msgId) => ({ wake: 'none', source: 'unresolved', address, msgId, result: 'skipped-test-universe' }),
    spawnMailFallback: () => {},
    postOfficeStateRoot: ctx.universeRoot,
    divertedRoot: join(ctx.universeRoot, 'diverted'),
    callerSeat: () => null,
    classifyHand: null,
    handCells: null,
  });
  const post = async (argv: string[]): Promise<string | null> => {
    try { await program.parseAsync(['msg', 'post', ...argv], { from: 'user' }); return null; }
    catch (e) { return e instanceof Error ? e.message : String(e); }
  };
  const rows = (): Array<{ sender: string; recipient: string; body: string; refs_json: string | null }> => {
    const store = new MsgStore(msgPath, { addressBook: null });
    try { return store.db.query('SELECT sender, recipient, body, refs_json FROM msg_messages ORDER BY id').all() as never; } finally { store.close(); }
  };
  return { msgPath, stderr, exits, post, rows };
}

/** DA1 · a seat's own post to an address nobody answers is refused with the guide — nothing stored. */
const da1: SimWorldScenario = {
  id: 'DA1',
  title: 'msg post to an address nobody answers → refused with the guide (nothing stored)',
  async run(ctx) {
    const u = universe(ctx);
    const error = await u.post(['--from', 'SIM-HAND-1', '--to', 'SIM-DEAD-BOX', '--kind', 'request', '--body', 'pregate 영수 회신 주세요']);
    const rows = u.rows();
    ctx.recorder.event('da1', { error, rows: rows.length, stderr: u.stderr, exits: u.exits });
    const want = 'no one answers SIM-DEAD-BOX — not sent. SIM-DEAD-BOX 자리는 없다 — 영수는 도구가 만든다 · 자원 결정은 SIM-KEEPER 루프';
    const told = error === want || u.stderr.some((l) => l.includes(want));
    if (told && rows.length === 0 && (error !== null || u.exits.some((c) => c !== 0))) return { ok: true };
    return fail('dead address accepted', `error ${JSON.stringify(error)} · rows ${JSON.stringify(rows)} · stderr ${JSON.stringify(u.stderr)} · exits ${JSON.stringify(u.exits)}`);
  },
};

/** DA2 · an old address with an answering party is forwarded (ref · body prefix · the sender is told). */
const da2: SimWorldScenario = {
  id: 'DA2',
  title: 'msg post to an alias address → forwarded to its answering party',
  async run(ctx) {
    const u = universe(ctx);
    const error = await u.post(['--from', 'SIM-HAND-1', '--to', 'SIM-OLD-LOOP', '--kind', 'report', '--body', 'heartbeat gap on loop x']);
    const rows = u.rows().map((r) => [r.sender, r.recipient, r.body, JSON.parse(r.refs_json ?? '[]').includes('forwarded-from:SIM-OLD-LOOP')]);
    ctx.recorder.event('da2', { error, rows, stderr: u.stderr });
    const ok = error === null && JSON.stringify(rows) === JSON.stringify([['SIM-HAND-1', 'SIM-OWNER', '[forwarded from SIM-OLD-LOOP] heartbeat gap on loop x', true]])
      && u.stderr.includes('msg post: SIM-OLD-LOOP → forwarded to SIM-OWNER (address book)');
    if (ok) return { ok: true };
    return fail('alias not forwarded', `error ${JSON.stringify(error)} · rows ${JSON.stringify(rows)} · stderr ${JSON.stringify(u.stderr)}`);
  },
};

/** DA3 · an automatic door's mail to a dead address goes to the row's reader — never back to the sender (→ fallback). */
const da3: SimWorldScenario = {
  id: 'DA3',
  title: 'automatic mail to a dead address → its reader · the reader itself → the fallback · a loop inbox address passes',
  async run(ctx) {
    const store = new MsgStore(join(ctx.universeRoot, 'messages.db'), { addressBook: BOOK });
    try {
      const a = store.post({ from: 'SIM-LOOP-A', to: 'SIM-DEAD-BOX', kind: 'request', body: 'scale-up proposal', door: 'graph:sim-loop-a' });
      const b = store.post({ from: 'SIM-KEEPER', to: 'SIM-DEAD-BOX', kind: 'request', body: 'keeper proposal', door: 'graph:sim-keeper' });
      const c = store.post({ from: 'SIM-HAND-1', to: 'SIM-KEEPER', kind: 'request', body: 'host down' }, { dedupe: true });
      const got = [a, b, c].map((m) => [m.from, m.to]);
      ctx.recorder.event('da3', { got });
      if (JSON.stringify(got) === JSON.stringify([['SIM-LOOP-A', 'SIM-KEEPER'], ['SIM-KEEPER', 'SIM-HQ'], ['SIM-HAND-1', 'SIM-KEEPER']])) return { ok: true };
      return fail('automatic mail misrouted', JSON.stringify(got));
    } finally { store.close(); }
  },
};

const T0 = Date.parse('2026-11-29T07:00:00.000Z');
const MIN = 60_000;
function sources(now: Date, over: Partial<FedSources>): FedSources {
  return { now, installedSha: null, panes: [], pool: [], turns: null, errors: null, queues: null, mail: null, hands: [], blocks: [], landingFreeze: null, landHolds: null,
    commitments: null, land: null, judge: null, loops: null, release: null, kpi: null, unmeasured: [], addressBook: BOOK, ...over };
}

/** DA4 · a hand waiting on a party nobody answers → anomaly ⊕ case to its coordinator · 30 min unnormalized → OP once. */
const da4: SimWorldScenario = {
  id: 'DA4',
  title: 'a hand waits on a missing party → waiting-on-missing-party anomaly ⊕ case (coordinator) · SLA passed → escalated once',
  async run(ctx) {
    const posts: Array<[string, string]> = [];
    const keys = new Set<string>();
    const post = (key: string, to: string): number | null => { if (keys.has(key)) return null; keys.add(key); posts.push([to, key.split(':').slice(0, 2).join(':')]); return posts.length; };
    const now = new Date(T0);
    const snap = buildFedSnapshot(sources(now, {
      hands: [{ id: 7001, from: 'SIM-HAND-2', to: 'SIM-DEAD-BOX', blockedSeat: 'SIM-HAND-2', reason: 'waiting on receipt', waitedMs: 12 * MIN },
        { id: 7002, from: 'SIM-HAND-3', to: 'SIM-KEEPER', blockedSeat: 'SIM-HAND-3', reason: 'host down', waitedMs: 5 * MIN }],
      waits: [{ waiter: 'SIM-HAND-2', party: 'SIM-DEAD-BOX', via: 'request #7000' }],
    }));
    const anomalies = snap.anomalies.filter((a) => a.rule === 'waiting-on-missing-party').map((a) => a.why);
    const deps = (at: Date) => ({ stateRoot: ctx.universeRoot, now: at, coordinatorOf: (s: string) => (s === 'SIM-HAND-2' ? 'SIM-LEAD' : null), post,
      policy: { idleMinutes: 120, requestWindowMinutes: 1440, caseSlaMinutes: 30, escalateTo: 'SIM-HQ', sender: 'SIM-SNAPSHOT' } });
    const first = syncWaitingCases(snap.waitingMissing ?? [], deps(now));
    const again = syncWaitingCases(snap.waitingMissing ?? [], deps(new Date(T0 + 10 * MIN)));
    const late = syncWaitingCases(snap.waitingMissing ?? [], deps(new Date(T0 + 31 * MIN)));
    const cases = readCases(ctx.universeRoot, WAITING_CASE_DOMAIN).map((c) => [c.id, c.owner, c.state]);
    ctx.recorder.event('da4', { anomalies, first, again, late, cases, posts });
    const ok = JSON.stringify(anomalies) === JSON.stringify(['SIM-HAND-2 waits on SIM-DEAD-BOX (✋ #7001 · request #7000) — nobody answers SIM-DEAD-BOX (address book) — SIM-DEAD-BOX 자리는 없다 — 영수는 도구가 만든다 · 자원 결정은 SIM-KEEPER 루프'])
      && JSON.stringify(first.opened) === JSON.stringify(['wait:SIM-HAND-2>SIM-DEAD-BOX']) && again.opened.length === 0 && again.escalated.length === 0
      && JSON.stringify(late.escalated) === JSON.stringify(['wait:SIM-HAND-2>SIM-DEAD-BOX'])
      && JSON.stringify(cases) === JSON.stringify([['wait:SIM-HAND-2>SIM-DEAD-BOX', 'SIM-KEEPER', 'escalated']])
      && JSON.stringify(posts) === JSON.stringify([
        // WAIT-TARGET-ANSWERS (#40999) · WAITING-MISSING-FORWARD-NOPANE (#42331): the waiter hears whom to ask instead at open, and the address book automation owner owns the case.
        ['SIM-HAND-2', 'waiting-on-missing-party:wait'], ['SIM-KEEPER', 'waiting-on-missing-party:wait'],
        ['SIM-HAND-2', 'waiting-on-missing-party:wait'], ['SIM-HQ', 'waiting-on-missing-party:wait']]);
    if (ok) return { ok: true };
    return fail('missing party not surfaced', JSON.stringify({ anomalies, first, again, late, cases, posts }));
  },
};

/** DA5 · the wait closes (the hand asks the answering party) → the case resolves · a seat with no pane is a missing party. */
const da5: SimWorldScenario = {
  id: 'DA5',
  title: 'the wait closes → case resolved · waiting on a seat with no live pane → anomaly',
  async run(ctx) {
    const post = (): number | null => 1;
    const policy = { idleMinutes: 120, requestWindowMinutes: 1440, caseSlaMinutes: 30, escalateTo: 'SIM-HQ', sender: 'SIM-SNAPSHOT' };
    const now = new Date(T0);
    const open = buildFedSnapshot(sources(now, { waits: [{ waiter: 'SIM-HAND-4', party: 'SIM-DEAD-BOX', via: 'request #8000' }] }));
    syncWaitingCases(open.waitingMissing ?? [], { stateRoot: ctx.universeRoot, now, coordinatorOf: () => 'SIM-LEAD', post, policy });
    const closed = buildFedSnapshot(sources(new Date(T0 + 5 * MIN), {}));
    const r = syncWaitingCases(closed.waitingMissing ?? [], { stateRoot: ctx.universeRoot, now: new Date(T0 + 5 * MIN), coordinatorOf: () => 'SIM-LEAD', post, policy });
    const gone = buildFedSnapshot(sources(now, {
      panes: [{ seat: 'SIM-LEAD-2', coordinator: true, status: { state: 'EXITED', since: T0 - 30 * MIN } }],
      blocks: [{ by: 'SIM-HAND-5', on: 'SIM-LEAD-2', cell: 'SIM-CELL-1', reason: 'scope?', at: new Date(T0 - 5 * MIN).toISOString() }],
    }));
    const why = gone.anomalies.filter((a) => a.rule === 'waiting-on-missing-party').map((a) => a.why);
    ctx.recorder.event('da5', { resolved: r.resolved, why });
    const ok = JSON.stringify(r.resolved) === JSON.stringify(['wait:SIM-HAND-4>SIM-DEAD-BOX'])
      && JSON.stringify(why) === JSON.stringify(['SIM-HAND-5 waits on SIM-LEAD-2 (block SIM-CELL-1) — SIM-LEAD-2 has no live pane (EXITED)']);
    if (ok) return { ok: true };
    return fail('wait lifecycle wrong', JSON.stringify({ resolved: r.resolved, why }));
  },
};

export const deadAddressScenarios: readonly SimWorldScenario[] = [da1, da2, da3, da4, da5];
