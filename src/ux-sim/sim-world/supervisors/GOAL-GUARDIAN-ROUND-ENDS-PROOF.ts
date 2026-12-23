// GUARDIAN-ROUND-ENDS · synthetic servers and letters only: the real end of a pulse, the real voice view, the real action rights.
// S: 12-23 five guardian rounds in a row were killed at 600 s. The report was written after the mail, so each left nothing. Answering one
//    letter asked every server for its processes again (two minutes, two of the servers switched off on purpose), and the command the answer
//    picked, `loop probe`, measured the whole federation inside the round (81 s and more).
// Q: does a round keep what it did when the mail runs over, and does a letter cost only what its answer needs?
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { reportThenMail } from '../../../kit/tick-clock/report-then-mail.js';
import { guardianDef } from '../../../guardian-agent/def.js';
import { guardianLive } from '../../../guardian-agent/live.js';
import { guardianFacts } from '../../../guardian-agent/voice.js';
import { runShell } from '../../../kit/reap/index.js';
import { liveOwnInboxPass } from '../../../loop-agent/own-inbox-pass.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { sanitizeHosts } from '../../../kit/resource-facts/index.js';
import { agentRightsFor, runProfileCommand, type ProfilePorts } from '../../../kit/agent-rights/profile.js';
import { homeostasisHome } from '../../../kit/coord-homeostasis/live.js';
import { budget, withTickBudget } from '../../../kit/tick-clock/index.js';
import { registerProbeCommand } from '../../../loop-agent/v3/coord-probe-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-GUARDIAN-ROUND-ENDS-PROOF', title: 'A guardian round keeps its results when a letter runs over, and a letter asks no server it does not need',
  async run(ctx) {
    try {
      const policies = guardianDef().policies, mailEnd = policies.pulse_mail_end_sec!, NODE_KILL = 600; // not-policy: graphs/triggers/recipes.yaml guardian-pulse
      assert.ok(mailEnd < NODE_KILL, `mail ends ${mailEnd}`);

      // C1 the guardian's real letter pass over a real mailbox. The answer never finishes: what the round did is on disk before the mail
      //    starts, the mail is cut at its end, and the round ends. The letter stays unread and the next round answers it.
      const wrote: Array<Record<string, unknown>> = [], mailRoot = join(ctx.universeRoot, 'mail'), box = new MsgStore(join(mailRoot, 'msg', 'messages.db'));
      const letterId = box.post({ from: 'TC', to: 'GUARDIAN', kind: 'question', body: 'sim: which server is the least busy?' }).id;
      let answering = 0, hang = true;
      const pass = () => liveOwnInboxPass('guardian', { stateRoot: mailRoot, now: new Date(), fallback: { address: 'GUARDIAN', l0: 'OP' }, openStore: () => ({ store: box, close() {} }),
        voice: async () => { answering++; return hang ? new Promise(() => {}) : { reply: 'sim-a', refs: [], folded: false }; } });
      const replies = () => (box.db.query('SELECT COUNT(*) AS n FROM msg_messages WHERE reply_to = ?').get(letterId) as { n: number }).n;
      const report = { spawned: ['lease'], route: 'sim-a' };
      const round = (leftMs: number) => ({ startedMs: Date.now() - mailEnd * 1000 + leftMs, endPolicy: 'pulse_mail_end_sec', policies, write: async (r: object) => { wrote.push(structuredClone(r) as never); }, mail: pass }); // not-policy: ms
      try {
        await reportThenMail(report, round(3000)); // not-policy: three seconds before the mail must end
        const cut = { answering, read: box.explicitAck('GUARDIAN', letterId), replies: replies() };
        hang = false; await reportThenMail({ route: 'sim-next' }, round(60_000)); // not-policy: the next round has a minute
        ctx.recorder.event('pulse.cut', { cut, next: { answering, read: box.explicitAck('GUARDIAN', letterId), replies: replies() } });
        assert.deepEqual([cut, answering, replies()], [{ answering: 1, read: null, replies: 0 }, 2, 1]);
        assert.equal(box.explicitAck('GUARDIAN', letterId), 'acked'); assert.equal(wrote.splice(2).length, 2);
      } finally { box.close(); }
      // the pass and its caller share one deadline: either the pass hands back what it deferred, or the caller says it was cut
      const inbox = wrote.map(w => w.inbox as Record<string, unknown>);
      assert.deepEqual([wrote.map(w => w.route), inbox[0]], [['sim-a', 'sim-a'], { pending: true }]); assert.ok(inbox[1]!.cut || inbox[1]!.deferred, JSON.stringify(inbox[1]));
      // E1 no time left at all: no letter is opened, the report is still there
      const clock = NODE_KILL * 1000; let opened = 0; wrote.length = 0;
      await reportThenMail({ route: 'sim-b' }, { startedMs: 0, endPolicy: 'pulse_mail_end_sec', policies, clock: () => clock, write: async r => { wrote.push(structuredClone(r) as never); }, mail: async () => { opened++; return null; } });
      assert.deepEqual([opened, wrote.length, wrote[1]!.route], [0, 2, 'sim-b']);

      // C2 a server the registry calls `standby` is not asked; a reserved one still is
      const row = (host: string, registryHealth: string) => ({ host, paid: true, hq: false, registryHealth });
      assert.deepEqual(sanitizeHosts([row('sim-off', 'standby'), row('sim-kept', 'degraded'), row('sim-on', 'ready')]), ['sim-kept', 'sim-on']);

      // C3 the view a letter is answered from asks no server, says so instead of «0 orphans», and asks one server when the answer cleans that one
      const asked: string[] = [], ask = { procs: (h: string) => { asked.push(h); return []; }, registry: () => [] };
      const letter = guardianLive(new Date(), [], { ...ask, later: true }); let told: string;
      try { told = guardianFacts(letter.view); assert.equal(asked.length, 0); assert.match(told, /재지 않았다/u); } finally { letter.close(); }
      const full = guardianLive(new Date(), [], ask); const all = asked.length, one = full.view.procs.keys().next().value!;
      try { assert.ok(all > 0); assert.doesNotMatch(guardianFacts(full.view), /재지 않았다/u); asked.length = 0; full.sweep!(one); assert.deepEqual(asked, [one]);
        // E4 a slow server uses up what is left of the round: it and the ones after it are unknown, and the rest are not asked
        let spent = 0; const slow = guardianLive(new Date(), [], { procs: h => { asked.push(h); spent = 9; return []; }, registry: () => [], later: true }); asked.length = 0; // not-policy: nine seconds
        try {
          const cut = withTickBudget(budget('left', { left: 5 }, { startedMs: 0, clock: () => spent * 1000 }), () => slow.sweep!()); // not-policy: seconds left
          ctx.recorder.event('sweep.cut', { all, asked: asked.length, unknown: [...cut.procs.values()].filter(v => v === null).length });
          assert.equal(asked.length, 1); assert.deepEqual([...cut.procs.values()], [...cut.procs.values()].map(() => null)); assert.ok(cut.procs.size >= all);
          assert.deepEqual(withTickBudget(budget('left', { left: 0 }), () => runShell('sim-off.invalid', 'true')), { ok: false, out: '' });
        } finally { slow.close(); }
      } finally { full.close(); }

      // C4 a command an answer runs gets what is left of the round, and is not started when nothing is left
      const given: number[] = [], rights = agentRightsFor('guardian')!;
      const ports = { exec: (argv: readonly string[], ms: number) => { given.push(ms); return { rc: 0, out: argv.join(' ') }; }, hosts: () => [], realPath: (p: string) => p, backup: () => null, writeFile() {}, ledger() {} } as unknown as ProfilePorts;
      const run = (leftSec: number) => withTickBudget(budget('left', { left: leftSec }), () => runProfileCommand(rights, { cmd: 'run', argv: ['git', 'status'] }, ports, { agent: 'GUARDIAN', by: 'sim', why: 'sim' }));
      const during = await run(5), after = await run(0); // not-policy: seconds left
      ctx.recorder.event('letter.cost', { all, given: given.map(ms => ms <= 5000), during: during?.status, after: after?.status }); // not-policy: the same five seconds
      assert.deepEqual([during?.status, after?.status, given.length], ['done', 'refused', 1]);
      assert.ok(given[0]! <= 5000); // not-policy: the same five seconds
      // E5 the list of commands an install knows is asked for within the same time, and not at all when nothing is left
      const listed: number[] = [], vocabulary = { ...rights, commands: (_: string, ms: number) => { listed.push(ms); return []; } };
      const eln = (leftSec: number) => withTickBudget(budget('left', { left: leftSec }), () => runProfileCommand(vocabulary, { cmd: 'run', argv: ['eln', 'fed', 'kpi'] }, ports, { agent: 'GUARDIAN', by: 'sim', why: 'sim' }));
      await eln(0); assert.equal(listed.length, 0); await eln(5); assert.equal(listed.length, 1); assert.ok(listed[0]! <= 5000); // not-policy: seconds left

      // C5 `loop probe` reads the last measurement with its age and measures nothing; E2 with none yet it says that
      const root = join(ctx.universeRoot, 'probe'), home = homeostasisHome(root), said: string[] = [], log = console.log;
      const probe = async () => { const loop = new Command().exitOverride(); registerProbeCommand(loop); console.log = (x: string) => { said.push(x); };
        try { await loop.parseAsync(['probe', '--state-root', root], { from: 'user' }); } finally { console.log = log; } };
      await probe();
      mkdirSync(home, { recursive: true }); writeFileSync(join(home, 'latest.md'), '# page');
      writeFileSync(join(home, 'facts.jsonl'), `${JSON.stringify({ at: new Date(Date.now() - 20 * 60_000).toISOString(), line: 'sim' })}\n`); // not-policy: twenty minutes ago
      const before = readFileSync(join(home, 'facts.jsonl'), 'utf8');
      await probe();
      ctx.recorder.event('probe.read', { none: said[0]!.slice(0, 12), age: /20분 전/u.test(said[1]!) }); // not-policy: display
      assert.match(said[0]!, /아직 잰 값이 없다/u); assert.match(said[1]!, /# page[\s\S]*20분 전/u);
      assert.deepEqual([readdirSync(home).sort(), readFileSync(join(home, 'facts.jsonl'), 'utf8')], [['facts.jsonl', 'latest.md'], before]);
      return { ok: true };
    } catch (e) { return simWorldFailure(e instanceof Error ? e.stack ?? e.message : String(e)); }
  },
}];
