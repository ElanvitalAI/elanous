import { mkdirSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMissionOutStore, runMissionOutWorker } from '../../../agent-mission/mission-out.js';
import { RELAY_OFF } from '../../../llm/brain-relay/policy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-56952F00-13339-1-PROOF',
  title: 'Relay a permitted test-green no-change receipt',
  async run(ctx) {
    const receipt = 'CHILD_RESULT CASE-1 pr=none test-green aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa 12 pass 0 fail';
    const permit = 'Implement the fix. If the named test src/example.test.ts is already green, make no change and report the result.';
    const policy = { ...RELAY_OFF, enabled: true, order: ['claude'], backends: { claude: { id: 'claude', route: 'claude', payer: 'claude-code', maxSessions: 1, enabled: true } } };
    async function mission(name: string, prompt: string, replies: string[]) {
      const root = join(ctx.universeRoot, name), cwd = join(root, 'work');
      mkdirSync(cwd, { recursive: true });
      const git = (...args: string[]) => { const p = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' }); if (!p.success) throw new Error(p.stderr.toString()); return p.stdout.toString().trim(); };
      git('init', '-q');
      mkdirSync(join(cwd, 'src'));
      writeFileSync(join(cwd, 'src/example.test.ts'), `import { test, expect } from 'bun:test'; test('named test', () => expect(1).toBe(${name === 'ordinary' ? 2 : 1}));\n`);
      git('add', 'src/example.test.ts');
      git('-c', 'user.email=sim@example.invalid', '-c', 'user.name=Sim', 'commit', '-qm', 'base');
      git('update-ref', 'refs/remotes/origin/main', 'HEAD');
      const base = git('rev-parse', 'HEAD'), cleanBefore = git('status', '--porcelain') === '';
      const namedTest = Bun.spawnSync([process.execPath, 'test', 'src/example.test.ts'], { cwd, stdout: 'pipe', stderr: 'pipe' });
      if (namedTest.success !== (name !== 'ordinary')) throw new Error(`named test had unexpected result for ${name}: ${namedTest.stderr}`);
      const store = createMissionOutStore(root);
      const record = store.create({ agent: 'acp-hq-relay', cwd, prompt, outputPath: join(root, 'internal'), targetOutputPath: join(root, 'result') });
      const requests: any[] = []; let ships = 0;
      const fetch = (async (input: any, init: any) => {
        if (String(input).endsWith('/close')) return Response.json({ parkedEnded: 0 });
        if (String(input).endsWith('/ship-mission')) { ships++; return Response.json({}); }
        const request = JSON.parse(String(init.body)); requests.push(request);
        const text = replies[Math.min(requests.length - 1, replies.length - 1)]!;
        return new Response([JSON.stringify({ admitted: { ref: 'claude:sim' } }), JSON.stringify({ event: { type: 'text', delta: text } }), JSON.stringify({ done: true })].join('\n'), { headers: { 'content-type': 'application/x-ndjson' } });
      }) as typeof globalThis.fetch;
      await runMissionOutWorker(root, record.missionId, undefined, { relay: { env: { PATH: process.env.PATH, HOME: root, ELANOUS_LLM_MODEL: 'hq:claude', ELANOUS_MISSION_RELAY_HOST: 'sim' }, slotsDir: join(root, 'slots'), relayPolicy: policy, relay: { url: () => 'http://hq.invalid', token: () => 'sim', fetch } } });
      return { end: store.read(record.missionId), output: existsSync(record.targetOutputPath) ? readFileSync(record.targetOutputPath, 'utf8') : '', requests, ships, namedTestGreen: namedTest.success, cleanBefore, cleanAfter: git('status', '--porcelain') === '', sameHead: git('rev-parse', 'HEAD') === base };
    }
    const happy = await mission('happy', permit, ['The named test already passes; no change is needed.', receipt]);
    const initial = JSON.stringify(happy.requests[0]?.messages ?? []);
    const follow = JSON.stringify(happy.requests[1]?.messages ?? []);
    const nudge = String(happy.requests[1]?.messages?.at(-1)?.content ?? '');
    const initialConditional = initial.includes('If changes are needed, edit files with WriteFile / EditFile / RunShell and commit locally') && !initial.includes('Edit files with the WriteFile / EditFile tools') && !initial.includes('Make the change') && initial.includes('CHILD_RESULT <goal> pr=none test-green') && initial.includes('HQ verifies the claim');
    const followEvidence = follow.includes('test-green') && !/commit (?:it|locally|then)/i.test(nudge) && !nudge.includes('Make the change');
    if (!initialConditional || !followEvidence) return simWorldFailure('C1: actual initial prompt makes commit conditional and asks for HQ-verified receipt; follow-up asks for evidence, not commit');
    if (!initialConditional || !followEvidence || !happy.namedTestGreen || !happy.cleanBefore || !happy.cleanAfter || !happy.sameHead || !follow.includes('The named test already passes; no change is needed.') || happy.end?.status !== 'completed' || happy.output !== receipt || happy.ships !== 0 || happy.requests.length !== 2) return simWorldFailure('W1: clean green mission preserves explanatory first reply, forwards receipt without shipment or commit nudge');
    const alternative = await mission('alternative', 'If the named test src/example.test.ts passes, leave the code unchanged.', ['The test passes already.', receipt]);
    if (alternative.end?.status !== 'completed' || alternative.output !== receipt || alternative.ships !== 0 || alternative.requests.length !== 2 || String(alternative.requests[1]?.messages?.at(-1)?.content ?? '').includes('Make the change')) return simWorldFailure('C1: equivalent unchanged wording must forward without commit nudge');
    const ordinary = await mission('ordinary', 'Implement the unfinished code; the named test is failing.', ['The test is not green.']);
    if (ordinary.end?.status !== 'failed' || !ordinary.end.error?.includes('no-commit-after-2-nudges') || ordinary.ships !== 0) return simWorldFailure('W2: ordinary unfinished work must fail without a commit');
    const malformed = await mission('malformed', permit, ['CHILD_RESULT CASE-1 pr=none test-green unknown 0 pass 0 fail']);
    if (malformed.end?.status !== 'failed' || malformed.output || malformed.ships !== 0) return simWorldFailure('W3: malformed receipt must not be forwarded');
    const unsupported = await mission('unsupported', 'Implement the unfinished code; the named test is failing.', [receipt]);
    if (unsupported.end?.status !== 'failed' || unsupported.output || unsupported.ships !== 0) return simWorldFailure('W3: unsupported receipt must not be forwarded');
    const documentation = await mission('documentation', 'If the named test src/example.test.ts passes, do not change the documentation; update the code.', [receipt]);
    if (documentation.end?.status !== 'failed' || documentation.output || documentation.ships !== 0) return simWorldFailure('W3: documentation-only restriction must not permit a no-change receipt');
    ctx.recorder.event('relay-no-change', { forwarded: true, shipped: false });
    return { ok: true };
  },
}];
