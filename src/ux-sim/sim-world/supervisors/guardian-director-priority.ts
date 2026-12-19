// SIM-WORLD supervisors · GUARDIAN-DIRECTOR-PRIORITY (대표 12-19 07:2x «호스트 태그 등은 수호자가 대신 적용하되, DIRECTOR 의 요청이
// 최우선으로 처리되는 구조»). Proves on a temp lease ledger (real writeHost · real host-registry.yaml policy · real consumeProposals):
//   1. N ordinary proposals (COS · older) ⊕ one confirmed DIRECTOR proposal (newest) → the guardian's next pass answers DIRECTOR's
//      first (applied · outside consume_per_tick) and the first reply mail is DIRECTOR's «우선 처리 회신»;
//   2. a DIRECTOR claim the els server did not confirm is an ordinary proposal — it waits behind the older ones;
//   3. writeHost with a hand-made `byConfirmed: true` gets no priority — confirmation exists only inside writeHostConfirmed (r1 ③);
//   4. the priority reply's first post fails → the proposal is overdue (alarm) and the next pass re-posts it, then it is not (r1 ②);
//   5. a confirmed priority proposal left unanswered past priority_alarm_min is named by overduePriority (the pulse's alarm).
//   7. a post outage longer than max_age: the owed priority reply stays overdue and is re-posted after recovery (r1b ①);
//   8. two confirmed rows for the same host·op·fields: the older is superseded and still answered as priority (r1b ①).
//   9. (r5 ①) a newer unconfirmed row by the same proposer for the same host·op·fields does not supersede the confirmed one;
//  10. (r5 ②) in one pass with budget to spare, an ordinary row never overwrites what the confirmed one set (host × field · tag ·
//      state): the same tag and retire↔restore lose, an unrelated tag in the same row still applies.
//  11. (r1e) a conflicting ordinary row with no budget left stays pending; a conflicting row by a proposer outside apply_from stays
//      left-for-crown.
// The general same-pass conflict model is the EDGE cell GUARDIAN-DIRECTOR-CONFLICT-RESOLVE.
// Entry points are the real doors (writeHostConfirmed · writeHost · consumeProposals · overduePriority). Only the outer boundaries
// are replaced: the els server (a fake unix socket answering `ls` with this pane's seat — outside the module) and the mail post.
// Before the fix the queue was oldest-first with a per-tick cap: DIRECTOR's request waited behind every older proposal.
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadHostTagSchema } from '../../../kit/resource-facts/host-tags.js';
import { hostRowOf, writeHost, writeHostConfirmed, type HostWrite } from '../../../resource-ledger/host-registry.js';
import { consumeProposals, loadProposalPolicy, overduePriority } from '../../../resource-ledger/host-proposals.js';
import { readResourceLedger, recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });

/** A fake els server on a unix socket: answers `auth` and `ls` (one pane · its seat = `seat()`) — the boundary writeHostConfirmed asks. */
async function fakeEls(dir: string, seat: () => string): Promise<{ env: Record<string, string>; close(): Promise<void> }> {
  const path = join(dir, 'els.sock');
  const server: Server = createServer(sock => {
    let buf = '';
    sock.on('data', chunk => {
      buf += chunk.toString('utf8');
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
        let req: { op?: string } = {}; try { req = JSON.parse(line) as { op?: string }; } catch { /* ignore */ }
        if (req.op === 'auth') sock.write(`${JSON.stringify({ exitCode: 0, message: 'auth: ok' })}\n`);
        else if (req.op === 'ls') sock.write(`${JSON.stringify({ exitCode: 0, message: JSON.stringify({ panes: [{ pane: 'p-sim', workspace: 'W-SIM', seat: seat() }] }) })}\n`);
        else sock.write(`${JSON.stringify({ exitCode: 1, message: 'unknown op' })}\n`);
      }
    });
  });
  await new Promise<void>(res => server.listen(path, () => res()));
  return {
    env: { ELANOUS_ELS_WS: 'W-SIM', ELANOUS_ELS_PANE: 'p-sim', ELANOUS_ELS_SOCKET: path, ELANOUS_ELS_RUNTIME_TOKEN_FILE: join(dir, 'no-runtime-token') },
    close: () => new Promise<void>(res => server.close(() => res())),
  };
}
const ENV_KEYS = ['ELANOUS_ELS_WS', 'ELANOUS_ELS_PANE', 'ELANOUS_ELS_SOCKET', 'ELANOUS_ELS_RUNTIME_TOKEN_FILE', 'ELANOUS_ELS_PANE_TOKEN', 'ELANOUS_ELS_OWNER_TOKEN'] as const;

async function scene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const dir = mkdtempSync(join(tmpdir(), 'sim-gdp-'));
  const savedEnv = Object.fromEntries(ENV_KEYS.map(k => [k, process.env[k]]));
  let paneSeat = '';
  const els = await fakeEls(dir, () => paneSeat);
  try {
    for (const k of ENV_KEYS) delete process.env[k];
    Object.assign(process.env, els.env);
    const ledger = join(dir, 'events.jsonl');
    const schema = loadHostTagSchema();
    const base = loadProposalPolicy();
    const policy = { ...base, consumePerTick: 2 };
    const t0 = Date.parse('2026-12-19T00:00:00.000Z');
    const at = (min: number) => new Date(t0 + min * 60_000);
    type W = Partial<HostWrite> & Pick<HostWrite, 'op' | 'host' | 'by'>;
    const w = (x: W, min: number) => writeHost({ reason: 'sim', ...x }, { ledgerPath: ledger, now: at(min), schema });
    // the real confirmed door — the fake els server says this pane's seat is `seat`
    const wc = async (x: W, min: number, seat: string) => { paneSeat = seat; return writeHostConfirmed({ reason: 'sim', ...x }, { ledgerPath: ledger, now: at(min), schema }); };
    const tags = (host: string) => [...(hostRowOf(foldWorld(readResourceLedger(ledger), at(0)).actors, host)?.tags ?? [])].sort();
    const mails: Array<{ to: string; body: string }> = [];
    let dropDirectorMails = 0;
    const pass = (min: number, pol = policy) => consumeProposals({
      now: at(min), policy: pol, events: () => readResourceLedger(ledger),
      write: x => writeHost(x, { ledgerPath: ledger, now: at(min), schema }),
      record: rows => recordWorldEvents(rows, ledger),
      reply: (_k, to, body) => { if (to === 'DIRECTOR' && dropDirectorMails > 0) { dropDirectorMails--; return null; } mails.push({ to, body }); return mails.length; },
    });
    const overdue = (min: number) => overduePriority(readResourceLedger(ledger), policy, at(min)).map(x => x.reason);

    // phase 1: N older COS proposals · a DIRECTOR claim the els server denies · a hand-made byConfirmed · the confirmed DIRECTOR
    const n = 3 + (ctx.seed % 3);
    const hosts = Array.from({ length: n + 4 }, (_, i) => `host-${i}`);
    for (const h of hosts) w({ op: 'add', host: h, by: 'GUARDIAN' }, 0);
    for (let i = 0; i < n; i++) w({ op: 'tag', host: hosts[i]!, by: 'COS', addTags: ['os:linux'], reason: `cos ${i}` }, 1 + i);
    const typed = await wc({ op: 'tag', host: hosts[n]!, by: 'DIRECTOR', addTags: ['os:linux'], reason: 'typed --by' }, n + 1, 'TC');
    const forged = w({ op: 'tag', host: hosts[n + 2]!, by: 'DIRECTOR', addTags: ['os:linux'], reason: 'forged', ...({ byConfirmed: true } as object) } as W, n + 2);
    const dirP = await wc({ op: 'tag', host: hosts[n + 1]!, by: 'DIRECTOR', addTags: ['os:macos'], reason: 'console' }, n + 3, 'DIRECTOR');
    const rows = readResourceLedger(ledger).filter(e => e.event === 'world-host-proposal') as Array<{ reason: string; byConfirmed?: boolean }>;
    const confirmedOf = Object.fromEntries(rows.filter(r => ['typed --by', 'forged', 'console'].includes(r.reason)).map(r => [r.reason, r.byConfirmed ?? null]));
    if ([typed, forged, dirP].some(x => x.result !== 'proposed')) return fail('not-proposals', [typed.result, forged.result, dirP.result]);

    // pass 1: DIRECTOR's reply post fails · pass 2: re-posted · pass 3: nothing owed
    dropDirectorMails = 1;
    const r1 = pass(n + 5);
    const order = r1.answered.map(a => `${a.proposal.by}:${a.proposal.reason}:${a.verdict}${a.priority ? ':priority' : ''}`);
    const directorTags = tags(hosts[n + 1]!);
    const overdueAfterFailedPost = overdue(n + 5 + policy.priorityAlarmMin + 1);
    const r2 = pass(n + 6);
    const directorMails = mails.filter(m => m.to === 'DIRECTOR').map(m => m.body.slice(0, m.body.indexOf(']') + 1));
    const overdueAfterRetry = overdue(n + 6 + policy.priorityAlarmMin + 1);
    const r3 = pass(n + 7);

    // phase 3 (r1b ①): the post is down longer than max_age — the owed reply stays overdue and goes out after recovery
    await wc({ op: 'tag', host: hosts[0]!, by: 'DIRECTOR', addTags: ['os:macos'], reason: 'long outage' }, 300, 'DIRECTOR');
    dropDirectorMails = 1;
    pass(301);
    const after = 301 + base.maxAgeHours * 60 + 30;
    const overdueBeyondMaxAge = overdue(after);
    dropDirectorMails = 0;
    const recovered = pass(after).resent ?? 0;
    const overdueAfterRecovery = overdue(after + 1);

    // phase 4: a confirmed DIRECTOR proposal nobody answers (guardian in shadow) → overdue past priority_alarm_min
    await wc({ op: 'tag', host: hosts[1]!, by: 'DIRECTOR', addTags: ['os:macos'], reason: 'late' }, 5000, 'DIRECTOR');
    const early = overdue(5001);
    const late = overdue(5000 + policy.priorityAlarmMin + 1);

    // phase 5 (r1b ①): two confirmed DIRECTOR rows for the same host·op·fields → the older is superseded and still answered as priority
    await wc({ op: 'tag', host: hosts[2]!, by: 'DIRECTOR', addTags: ['os:linux'], reason: 'first ask' }, 6000, 'DIRECTOR');
    await wc({ op: 'tag', host: hosts[2]!, by: 'DIRECTOR', addTags: ['os:macos'], reason: 'second ask' }, 6001, 'DIRECTOR');
    const before5 = mails.length;
    const twice = pass(6002).answered.filter(a => a.proposal.host === hosts[2]).map(a => `${a.proposal.reason}:${a.verdict}${a.priority ? ':priority' : ''}`);
    const twiceMails = mails.slice(before5).filter(m => m.to === 'DIRECTOR' && m.body.includes(`] ${hosts[2]} tag`)).map(m => m.body.slice(0, m.body.indexOf(']') + 1));

    // phase 6 (r5 ①): confirmed add os:macos, then a newer unconfirmed add os:linux by the same proposer for the same host·op·fields
    const big = { ...policy, consumePerTick: 10 };
    w({ op: 'add', host: 'host-r1', by: 'GUARDIAN' }, 6990);
    await wc({ op: 'tag', host: 'host-r1', by: 'DIRECTOR', addTags: ['os:macos'], reason: 'confirmed A' }, 7000, 'DIRECTOR');
    await wc({ op: 'tag', host: 'host-r1', by: 'DIRECTOR', addTags: ['os:linux'], reason: 'unconfirmed A' }, 7001, '');
    const sameBy = pass(7002, big).answered.filter(a => a.proposal.host === 'host-r1').map(a => `${a.proposal.reason}:${a.verdict}${a.priority ? ':priority' : ''}`);
    const sameByTags = tags('host-r1');

    // phase 7 (r5 ②): another proposer, same pass, budget to spare — the same tag and retire↔restore lose, an unrelated tag applies
    w({ op: 'add', host: 'host-r2', by: 'GUARDIAN' }, 7990); w({ op: 'add', host: 'host-r3', by: 'GUARDIAN' }, 7990);
    w({ op: 'tag', host: 'host-r2', by: 'COS', removeTags: ['os:macos'], addTags: ['role:service'], reason: 'cos mixed' }, 7995);
    w({ op: 'restore', host: 'host-r3', by: 'COS', reason: 'cos restore' }, 7996);
    await wc({ op: 'tag', host: 'host-r2', by: 'DIRECTOR', addTags: ['os:macos'], reason: 'console tag' }, 8000, 'DIRECTOR');
    await wc({ op: 'retire', host: 'host-r3', by: 'DIRECTOR', reason: 'console retire' }, 8000, 'DIRECTOR');
    const crossBy = pass(8002, big).answered.filter(a => a.proposal.host === 'host-r2' || a.proposal.host === 'host-r3')
      .map(a => `${a.proposal.reason}:${a.verdict}${a.priority ? ':priority' : ''}`);
    const crossTags = tags('host-r2');
    const r3State = hostRowOf(foldWorld(readResourceLedger(ledger), at(0)).actors, 'host-r3')?.state ?? null;

    // phase 8 (r1e ①): budget 0 — the confirmed row applies, the conflicting COS row is not answered (stays pending)
    w({ op: 'add', host: 'host-r4', by: 'GUARDIAN' }, 8990);
    w({ op: 'tag', host: 'host-r4', by: 'COS', removeTags: ['os:macos'], reason: 'cos no budget' }, 8995);
    await wc({ op: 'tag', host: 'host-r4', by: 'DIRECTOR', addTags: ['os:macos'], reason: 'console r4' }, 9000, 'DIRECTOR');
    const noBudget = pass(9002, { ...policy, consumePerTick: 0 }).answered.filter(a => a.proposal.host === 'host-r4').map(a => `${a.proposal.reason}:${a.verdict}${a.priority ? ':priority' : ''}`);
    // phase 9 (r1e ②): a conflicting row by a proposer outside apply_from → left-for-crown, not superseded
    w({ op: 'add', host: 'host-r5', by: 'GUARDIAN' }, 9990);
    w({ op: 'tag', host: 'host-r5', by: 'reconcile-proposal(sim)', removeTags: ['os:macos'], reason: 'outsider' }, 9995);
    await wc({ op: 'tag', host: 'host-r5', by: 'DIRECTOR', addTags: ['os:macos'], reason: 'console r5' }, 10000, 'DIRECTOR');
    const outsider = pass(10002, big).answered.filter(a => a.proposal.host === 'host-r5').map(a => `${a.proposal.reason}:${a.verdict}${a.priority ? ':priority' : ''}`);

    const obs = { seed: ctx.seed, confirmedOf, first: order[0], firstPassAnswered: order.length,
      unconfirmedAnsweredFirstPass: order.filter(o => /typed --by|forged/.test(o)),
      directorTags, overdueAfterFailedPost, resent: r2.resent ?? 0, directorMails, overdueAfterRetry, thirdPassResent: r3.resent ?? 0,
      overdueBeyondMaxAge, recovered, overdueAfterRecovery, early, late, twice, twiceMails, sameBy, sameByTags, crossBy, crossTags, r3State, noBudget, outsider };
    ctx.recorder.event('sup:guardian-director-priority', { ...obs, order });
    const want = {
      confirmedOf: { 'typed --by': false, forged: null, console: true },
      first: 'DIRECTOR:console:applied:priority', firstPassAnswered: 3,
      // the denied / forged claims wait behind the older COS rows (budget 2)
      unconfirmedAnsweredFirstPass: [],
      directorTags: ['os:macos'], overdueAfterFailedPost: ['console'], resent: 1, directorMails: ['[수호자 · 우선 처리 회신]'],   // the first post failed · re-posted on pass 2
      overdueAfterRetry: [], thirdPassResent: 0,
      overdueBeyondMaxAge: ['long outage'], recovered: 1, overdueAfterRecovery: [], early: [], late: ['late'],
      twice: ['first ask:superseded:priority', 'second ask:applied:priority'], twiceMails: ['[수호자 · 우선 처리 회신]', '[수호자 · 우선 처리 회신]'],
      sameBy: ['confirmed A:applied:priority', 'unconfirmed A:applied'], sameByTags: ['os:linux', 'os:macos'],
      crossBy: ['console tag:applied:priority', 'console retire:applied:priority', 'cos mixed:applied', 'cos restore:superseded'],
      crossTags: ['os:macos', 'role:service'], r3State: 'retired',
      noBudget: ['console r4:applied:priority'], outsider: ['console r5:applied:priority', 'outsider:left-for-crown'],
    };
    const { seed: _s, ...got } = obs;
    if (JSON.stringify(got) !== JSON.stringify(want)) return fail('director-priority-mismatch', { got, want, order });
    return { ok: true };
  } finally {
    for (const k of ENV_KEYS) { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k]; }
    await els.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'GUARDIAN-DIRECTOR-PRIORITY',
    title: 'GUARDIAN-DIRECTOR-PRIORITY: a confirmed DIRECTOR proposal heads the guardian queue (answered first · outside the per-tick cap), an unconfirmed or hand-made claim does not jump it, a priority reply that failed is re-posted at any age, and an unanswered one alarms past priority_alarm_min',
    run: scene,
  },
];
