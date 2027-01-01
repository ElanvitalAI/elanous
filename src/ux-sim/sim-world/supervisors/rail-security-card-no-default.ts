import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync, existsSync, appendFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { railLedgerRun } from '../../../cli/rail-ledger-cli.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { runGitCommand } from '../../../git-fs/runner.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { recordGreen } from '../../../land-graph/train/main-red-state.js';
import { runLanding } from '../../../loops/rail-landing-node.js';
import { triggerEventLedgerPath } from '../../../loops/trigger-events.js';
import { defaultMsgStorePath, openMsgStore } from '../../../msg/msg-store.js';
import { simCli } from '../../in-process-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const at = (m: number) => new Date(Date.UTC(2026, 11, 19, 0, m));
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RAIL-SECURITY-CARD-NO-DEFAULT',
  title: 'Expired security install questions are reissued without approval',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, 'security'), repo = join(root, 'repo.git'), seat = join(root, 'seat');
      mkdirSync(repo, { recursive: true }); mkdirSync(seat, { recursive: true });
      const git = (...args: string[]) => {
        const r = runGitCommand(repo, ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args],
          { env: { ...process.env, GIT_AUTHOR_DATE: at(0).toISOString(), GIT_COMMITTER_DATE: at(0).toISOString() } });
        if (r.status) throw new Error(r.stderr); return r.stdout.trim();
      };
      git('init', '-qb', 'main'); git('remote', 'add', 'origin', repo);
      const land = (path: string, text: string) => {
        mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text);
        git('add', '.'); git('commit', '-qm', text); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
        const sha = git('rev-parse', 'HEAD'); recordGreen(root, sha, at(0), undefined); return sha;
      };
      const base = land('README.md', 'base');
      const safe = land('src/kit/example.ts', 'safe');
      const head = land('src/secret/a.ts', 'secret');
      const olderTip = land('src/secret/b.ts', 'second secret');
      const io = { stateRoot: root, policy: loadIncidentPolicy().policy! };
      const tick = (m: number) => runLanding({ stage: 'live', window: at(m).toISOString(), vars: { stateRoot: root, seatState: seat } } as unknown as Parameters<typeof runLanding>[0], at(m), { commit: base }, io);
      const ledger = new DecisionLedger({ stateDir: root, now: () => at(61), repoRoot: repo, releaseRoot: root });
      const first = tick(61);
      assert.ok('card' in first && first.card, 'security range must ask');
      const card = first.card;
      assert.equal(ledger.show(card).status, 'open');
      const events = triggerEventLedgerPath(root);
      assert.ok(existsSync(events), 'safe prefix must be dispatched while card waits');
      const lines = readFileSync(events, 'utf8');
      assert.ok(lines.includes(safe.slice(0, 12)), 'dispatch must name safe revision');
      assert.ok(!lines.includes(head.slice(0, 12)), 'security revision must not be dispatched');
      const facts = resolveFacts({ policy: null, actors: ['hq', 'edge'].map(host => ({ id: `host:${host}`, kind: 'host' as const, host, declaredState: 'on' as const, state: 'on' as const, reason: null,
        meta: { tags: [host === 'hq' ? 'os:linux' : 'os:darwin', 'role:hand'], registryHealth: 'ready', health: 'healthy' } })) });
      const calls: string[] = [], errors: string[] = [];
      const install = () => railLedgerRun([], { stateRoot: root, host: 'hq', env: { OPS_GRAPH: 'rail', ELANOUS_ACTOR: 'graph:rail-on-landing/GUARDIAN', ELANOUS_WHY: 'ops landing' },
        now: () => at(77), installedCommit: () => base, railAllowed: () => true, releaseStep: async () => null, readWorldFacts: () => facts,
        out: () => {}, err: line => errors.push(line), installHost: async ({ sha }) => { calls.push(sha); return { ok: true, installedSha: sha }; } },
        { worldHosts: true, railDir: join(root, 'rail-device'), pinRepo: repo });
      const newest = land('src/kit/later.ts', 'later green');
      assert.notEqual(newest, olderTip);
      const next = tick(76);
      assert.equal(ledger.show(card).status, 'withdrawn', 'expired security card closes');
      assert.ok('card' in next && next.card && next.card !== card, 'expiry reissues card');
      assert.equal(ledger.show(next.card).status, 'open');
      assert.ok(ledger.show(next.card).scqa.s.includes(newest), 'replacement names newest green revision');
      assert.ok(ledger.show(next.card).pendingQuestion?.includes('Changed lines (added, deleted, path):'));
      assert.ok(ledger.show(next.card).pendingQuestion?.includes('1\t0\tsrc/secret/a.ts'));
      assert.ok(ledger.show(next.card).pendingQuestion?.includes('1\t0\tsrc/secret/b.ts'));
      const alerts = (to: string) => { const store = openMsgStore(defaultMsgStorePath(root));
        try { return store.listByRecipient(to).filter(m => m.body.includes('Two security install questions expired unanswered.')); }
        finally { store.close(); } };
      assert.equal(alerts('DIRECTOR').length, 0); assert.equal(alerts('GUARDIAN').length, 0);
      assert.ok(!('decision' in next && next.decision), 'expiry does not approve installation');
      const repeat = tick(76);
      assert.ok(!('decision' in repeat && repeat.decision), 'repeated tick does not approve');
      assert.deepEqual(ledger.list({ status: 'open' }).map(e => e.id), [next.card], 'repeated tick leaves exactly one card');
      assert.equal(await install(), 0, errors.join('; '));
      assert.deepEqual(calls, [safe, safe], 'real rail door must install only the safe prefix on both hosts');
      const failedCalls: string[] = [], failedErrors: string[] = [];
      const failed = await railLedgerRun([], { stateRoot: root, host: 'hq', env: { OPS_GRAPH: 'rail', ELANOUS_ACTOR: 'graph:rail-on-landing/GUARDIAN', ELANOUS_WHY: 'ops landing' },
        now: () => at(78), installedCommit: () => base, railAllowed: () => true, releaseStep: async () => null, readWorldFacts: () => facts,
        out: () => {}, err: line => failedErrors.push(line), installHost: async ({ sha, host }) => { failedCalls.push(sha); return host === 'edge'
          ? { ok: false, installedSha: null, detail: 'transport timeout', transportRc: 255 } : { ok: true, installedSha: sha }; } },
        { worldHosts: true, railDir: join(root, 'rail-timeout'), pinRepo: repo });
      assert.notEqual(failed, 0, 'a timed-out host is not a successful installation');
      assert.ok(failedCalls.length > 0 && failedCalls.every(sha => sha === safe), 'timeout never selects the security revision');
      assert.equal(ledger.show(next.card).status, 'open');
      for (const unknown of ['', 'unknown']) {
        const refused = await railLedgerRun([], { stateRoot: root, host: 'hq', env: { OPS_GRAPH: 'rail', ELANOUS_ACTOR: 'graph:rail-on-landing/GUARDIAN', ELANOUS_WHY: 'ops landing' },
          now: () => at(79), installedCommit: () => unknown, railAllowed: () => true, releaseStep: async () => null, readWorldFacts: () => facts,
          out: () => {}, err: () => {}, installHost: async () => { throw new Error('unknown base must not reach a device'); } },
          { worldHosts: true, railDir: join(root, `rail-unknown-${unknown || 'empty'}`), pinRepo: repo });
        assert.notEqual(refused, 0, 'an empty or unknown installed revision is refused');
      }
      // Recreate the durable boundary of a process cut: the expired card was closed,
      // but no replacement receipt was written. Two real processes retry at once.
      new DecisionLedger({ stateDir: root, now: () => at(91), repoRoot: repo, releaseRoot: root })
        .withdraw(next.card, 'Security approval expired without an answer.');
      const childCode = `import { runLanding } from ${JSON.stringify(new URL('../../../loops/rail-landing-node.ts', import.meta.url).pathname)};
        import { loadIncidentPolicy } from ${JSON.stringify(new URL('../../../kit/incident/index.ts', import.meta.url).pathname)};
        const [root, seat, base, time] = process.argv.slice(1); const now = new Date(time);
        const result = runLanding({ stage: 'live', window: time, vars: { stateRoot: root, seatState: seat } }, now, { commit: base }, { stateRoot: root, policy: loadIncidentPolicy().policy });
        console.log(JSON.stringify(result));`;
      const child = () => new Promise<{ code: number | null; out: string; err: string }>((resolve, reject) => {
        const p = spawn(process.execPath, ['-e', childCode, root, seat, base, at(91).toISOString()], { stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '', err = ''; p.stdout.on('data', b => out += String(b)); p.stderr.on('data', b => err += String(b));
        p.on('error', reject); p.on('close', code => resolve({ code, out, err }));
      });
      const children = await Promise.all([child(), child()]);
      for (const result of children) assert.equal(result.code, 0, result.err);
      const secondExpiry = JSON.parse(children.map(c => c.out.trim().split('\n').at(-1)!).find(line => JSON.parse(line).card)!) as { card?: string; decision?: string };
      assert.equal(ledger.show(next.card).status, 'withdrawn');
      assert.ok(secondExpiry.card && secondExpiry.card !== next.card);
      assert.deepEqual(ledger.list({ status: 'open' }).map(e => e.id), [secondExpiry.card], 'concurrent recovery creates one open card');
      assert.equal(readFileSync(events, 'utf8').split('\n').filter(line => line.includes('rail.now')).length, 1, 'concurrent recovery does not duplicate dispatch');
      // A broken durable record must be an error, never an approval or an extra event.
      const receipt = join(root, 'loops/rail-on-condition.jsonl');
      const intact = readFileSync(receipt, 'utf8');
      appendFileSync(receipt, '{broken\n');
      assert.throws(() => tick(92));
      assert.equal(readFileSync(events, 'utf8').split('\n').filter(line => line.includes('rail.now')).length, 1);
      writeFileSync(receipt, intact);
      tick(91);
      const thirdExpiry = tick(106);
      assert.ok('card' in thirdExpiry && thirdExpiry.card && thirdExpiry.card !== secondExpiry.card);
      for (const to of ['DIRECTOR', 'GUARDIAN']) {
        const sent = alerts(to);
        assert.equal(sent.length, 1, `${to} receives one escalation`);
        assert.ok(sent[0]!.body.includes('src/secret/a.ts'));
        assert.ok(sent[0]!.body.includes('src/secret/b.ts'));
      }
      const run = (args: string[]) => simCli(['decisions', ...args], { mode: 'spawn', stateRoot: root, allowPaths: [['decisions']] });
      const emptyVote = await run(['decide', thirdExpiry.card, 'a', '--auto', '--agent', 'OP', '--delegation', 'review', '--note', '']);
      assert.notEqual(emptyVote.exitCode, 0, 'an empty approval is refused');
      assert.equal(ledger.show(thirdExpiry.card).status, 'open');
      const vote = ['decide', thirdExpiry.card, 'a', '--auto', '--agent', 'OP', '--delegation', 'review', '--note', 'src/secret/a.ts'];
      const [bad, concurrent] = await Promise.all([run(vote), run(vote)]);
      for (const rejected of [bad, concurrent]) { assert.notEqual(rejected.exitCode, 0); assert.ok(rejected.stderr.includes('src/secret/b.ts')); }
      assert.equal(ledger.show(thirdExpiry.card).status, 'open');
      const good = await run(['decide', thirdExpiry.card, 'a', '--auto', '--agent', 'OP', '--delegation', 'review', '--note', 'src/secret/a.ts src/secret/b.ts']);
      assert.equal(good.exitCode, 0);
      const approved = tick(107);
      assert.equal('decision' in approved ? approved.decision : undefined, 'council-approve');
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error instanceof Error ? error.stack ?? error.message : error)); }
  },
}];
