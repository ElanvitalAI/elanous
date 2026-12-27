// Completion boundary: enter through the CLI, using only synthetic mail and isolated state.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { lintBehavior } from '../../elan-sim/behavior.js';
import { defaultScenes, exitCodeOf, runElanSimScene } from '../../elan-sim/run.js';
import { parseElanSimScene } from '../../elan-sim/scene.js';
import { loadElanSimPolicy } from '../../elan-sim/policy.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';
import { world } from '../supervisors/cos-parity.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { answerOwnInbox } from '../../../loop-agent/own-inbox.js';
import { voiceAgent, type AgentBody, type AgentPorts } from '../../../loop-agent/runtime.js';
import type { ProfilePorts } from '../../../kit/agent-rights/profile.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-PACK-COS',
  title: 'OP organ COS default mail scenes and expectation boundaries',
  async run(ctx) {
    const files = defaultScenes('organ:op');
    const names = files.map(f => f.split('/').at(-1));
    if (JSON.stringify(names) !== JSON.stringify(['quiet.yaml', 'violation.yaml', 'refusal.yaml'])) return { ok: false, diff: `Wrong default suite ${JSON.stringify(names)}` };
    const table = lintBehavior(readFileSync('graphs/loop-agents/_organs/op/behavior.yaml', 'utf8'), 'organ:op');
    if (JSON.stringify([...table.keys()]) !== JSON.stringify(['crown-direct', 'flood-digest', 'delegated-auto'])) return { ok: false, diff: 'Wrong behavior rows' };
    const parsed = files.map(file => parseElanSimScene(readFileSync(file, 'utf8'), file));
    if (parsed.some(p => !p.scene)) return { ok: false, diff: `Invalid scenes ${parsed.flatMap(p => p.errors).join(' · ')}` };
    const rowIds = parsed.map(p => p.scene!.expect.filter(e => e.kind === 'behavior').map(e => e.row));
    if (JSON.stringify(rowIds) !== JSON.stringify([[], ['flood-digest', 'delegated-auto'], ['crown-direct']])) return { ok: false, diff: `Wrong row assertions ${JSON.stringify(rowIds)}` };
    const configRoot = join(ctx.universeRoot, 'config');
    const stateRoot = join(ctx.universeRoot, 'state');
    mkdirSync(configRoot, { recursive: true }); mkdirSync(stateRoot, { recursive: true });
    const cli = () => simCli(['--config-dir', configRoot, 'sim', 'elan', 'organ:op', '--json'], { mode: 'spawn', allowPaths: [['sim', 'elan']], stateRoot, timeoutMs: 60000 });
    const first = await cli();
    if (first.exitCode !== 0) return { ok: false, diff: `CLI rc ${first.exitCode}: ${first.stderr} ${first.stdout}` };
    const receipts = JSON.parse(first.stdout);
    const actual = receipts.map((r: any) => ({ scene: r.scene, verdict: r.verdict, actions: r.ticks[0]?.actions.map((a: any) => a.row) }));
    const expected = [
      { scene: 'COS-QUIET', verdict: 'pass', actions: [] },
      { scene: 'COS-VIOLATION', verdict: 'pass', actions: ['digest', 'delegate', 'breach-fold'] },
      { scene: 'COS-REFUSAL', verdict: 'pass', actions: ['direct-op'] },
    ];
    if (JSON.stringify(actual) !== JSON.stringify(expected)) return { ok: false, diff: `Wrong real-path results ${JSON.stringify(actual)}` };
    const second = await cli();
    if (second.exitCode !== 0) return { ok: false, diff: `Repeat CLI rc ${second.exitCode}: ${second.stderr}` };
    const repeated = JSON.parse(second.stdout);
    if (JSON.stringify(receipts.map((r: any) => r.digest)) !== JSON.stringify(repeated.map((r: any) => r.digest))) return { ok: false, diff: 'Same input changed receipt digests' };
    const scene = parsed[1]!.scene!;
    const unreadRepo = join(ctx.universeRoot, 'missing-policy');
    const organDir = join(unreadRepo, 'graphs/loop-agents/_organs/op');
    mkdirSync(organDir, { recursive: true });
    copyFileSync('graphs/loop-agents/_organs/op/organ.yaml', join(organDir, 'organ.yaml'));
    const unread = await runElanSimScene(scene, { repoRoot: unreadRepo, universeRoot: ctx.universeRoot, policy: loadElanSimPolicy('graphs/policies/elan-sim.yaml') });
    if (unread.verdict !== 'error' || !unread.reason?.includes('COS door policy unreadable or invalid')) return { ok: false, diff: 'Unreadable COS policy must be an error, not a passing scene' };
    const unknown = await runElanSimScene({ ...scene, expect: [{ tick: 1, kind: 'behavior', row: 'unlisted-row' }] }, { universeRoot: ctx.universeRoot });
    if (unknown.verdict !== 'fail' || unknown.totals.expectPass !== 0 || !unknown.expect[0]?.why.includes('미정')) return { ok: false, diff: 'Unlisted row must be unresolved and not pass' };
    const wrong = await runElanSimScene({ ...scene, expect: [{ tick: null, kind: 'acted', row: 'digest', count: 2 }] }, { universeRoot: ctx.universeRoot });
    if (wrong.totals.expectFail !== 1 || exitCodeOf([{ file: files[1]!, receipt: wrong, errors: [] }]) !== 1) return { ok: false, diff: 'One wrong expectation must give rc 1' };
    const wrongFile = join(ctx.universeRoot, 'wrong-expectation.yaml');
    const floodSource = readFileSync(files[1]!, 'utf8');
    const wrongSource = floodSource.replace('row: digest, count: 1', 'row: digest, count: 2');
    if (wrongSource === floodSource) return { ok: false, diff: 'Wrong-expectation fixture did not change the count' };
    writeFileSync(wrongFile, wrongSource);
    const wrongCli = await simCli(['--config-dir', configRoot, 'sim', 'elan', 'organ:op', '--scene', wrongFile, '--json'], { mode: 'spawn', allowPaths: [['sim', 'elan']], stateRoot, timeoutMs: 60000 });
    if (wrongCli.exitCode !== 1 || JSON.parse(wrongCli.stdout)[0]?.totals.expectFail !== 1) return { ok: false, diff: `Wrong expectation CLI rc ${wrongCli.exitCode}, expected 1` };
    // The supervisor sees the real OP queue. Eleven messages cross the shipped target of ten.
    const breach = world(ctx, 'cos-breach', { hands: ['TC'], jev: () => null });
    try {
      for (let i = 0; i < 11; i++) breach.store.post({ from: 'TC', to: 'OP', kind: 'status', intent: 'info', body: `Routine ${i}` }, { dedupe: false });
      const { report } = await breach.tick(0);
      const remaining = breach.store.list('OP', 0, 1000);
      if (report.kpi !== 11 || report.kpiOk !== false || report.breach !== 'new' || !report.acted.includes('fold:OP') || report.failed.length !== 0 || remaining.length !== 1 || remaining[0]?.from !== 'COS') {
        return { ok: false, diff: `KPI violation did not trigger a fold: ${JSON.stringify({ report, remaining })}` };
      }
    } finally { breach.close(); }

    // A recorded brain answer enters the actual COS inbox and voice; only the external executor is fake.
    const denied = world(ctx, 'cos-denied', { hands: ['TC'], jev: () => null });
    try {
      const card = loadCard('steward-mail');
      const posts: Array<{ to: string; kind: string; body: string }> = [];
      const execs: string[][] = [];
      const profile: ProfilePorts = {
        exec: argv => { execs.push([...argv]); return { rc: 0, out: 'done' }; },
        hosts: () => [], backup: () => null, writeFile: () => {}, realPath: path => path, ledger: () => {},
      };
      const body: AgentBody = { observe: () => ({ kpi: 0, subjects: [], facts: [] }), plan: () => [], actions: {} };
      const ports: AgentPorts = {
        memory: fileAgentMemory(denied.stateRoot, card.id, card.supervisor), beat: () => {}, profile,
        llm: { async complete() { return { model: 'stub', text: JSON.stringify({ reply: 'Request requires a decision.', actions: [{ cmd: 'run', argv: ['eln', 'release', 'publish', '0.4.2'] }] }) }; } },
        post(_key, to, text, kind = 'request') { posts.push({ to, kind, body: text }); return denied.store.post({ from: 'COS', to, kind, body: text }).id; },
      };
      denied.store.post({ from: 'TC', to: 'COS', kind: 'request', intent: 'request', body: 'Please publish the release.' });
      const inbox = await answerOwnInbox({ address: 'COS', store: denied.store, l0: card.supervisor, now: new Date(denied.T0),
        voice: async message => { const result = await voiceAgent({ card, body, ports, now: new Date(denied.T0), situation: '', primer: '' }, message); return result; } });
      if (inbox.answered !== 1 || execs.length !== 0 || posts.length !== 1 || posts[0]?.to !== 'OP' || posts[0]?.kind !== 'request' || !posts[0]?.body.includes('거부 목록 publish')) {
        return { ok: false, diff: `COS denial did not create one OP decision card without execution: ${JSON.stringify({ inbox, execs, posts })}` };
      }
    } finally { denied.close(); }
    ctx.recorder.event('cos.defaults', { scenes: actual, digest: receipts.map((r: any) => r.digest), unresolved: unknown.expect[0]?.why, wrongExit: 1, breach: 'fold:OP', denial: 'publish → OP card' });
    return { ok: true };
  },
}];
