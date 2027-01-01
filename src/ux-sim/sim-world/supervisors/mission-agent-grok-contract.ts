// Compare the mission contract at the worker boundary, using only fake external hands.
import type { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { createMissionOutStore, createProcessAgentRunner, runMissionOutWorker, type MissionAgent, type MissionOutRecord } from '../../../agent-mission/mission-out.js';
import { getUserConfig, runWithUserConfigSnapshot } from '../../../user-config.js';

export async function compareMissionContracts(root: string, grok: MissionOutRecord): Promise<string | undefined> {
  const store = createMissionOutStore(root);
  const shape = (record: MissionOutRecord | null) => {
    if (!record) return { missing: true };
    const replies = store.replies(record.missionId).filter(reply => reply.done);
    let output: string | undefined;
    try { output = readFileSync(record.targetOutputPath, 'utf8'); } catch { /* reported in the contract below */ }
    return {
      status: record.status, hasOutput: !!output, storedMatchesOutput: !!output && record.result === output,
      replyCount: replies.length, replyType: replies[0]?.type, replyDone: replies[0]?.done,
      replyMatchesOutput: !!output && replies[0]?.text === output,
      replyHasMissionId: replies[0]?.missionId === record.missionId,
      replySequenceType: typeof replies[0]?.sequence, replyTimestampType: typeof replies[0]?.createdAt,
    };
  };
  const expected = { status: 'completed', hasOutput: true, storedMatchesOutput: true, replyCount: 1,
    replyType: 'mission.reply', replyDone: true, replyMatchesOutput: true, replyHasMissionId: true,
    replySequenceType: 'number', replyTimestampType: 'string' };
  const grokShape = shape(grok);
  if (JSON.stringify(grokShape) !== JSON.stringify(expected)) return `grok mission contract is wrong: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(grokShape)}`;

  const home = join(root, 'contract-home');
  mkdirSync(join(home, '.codex'), { recursive: true });
  writeFileSync(join(home, '.codex', 'auth.json'), JSON.stringify({ tokens: { refresh_token: 'sim' } }));
  writeFileSync(join(home, '.claude.json'), JSON.stringify({ oauthAccount: { id: 'sim' } }));
  const env = { HOME: home, CODEX_HOME: join(home, '.codex'), PATH: '/usr/bin:/bin' };
  for (const agent of ['codex', 'claude', 'agy', 'acp-hq-relay'] as const satisfies readonly MissionAgent[]) {
    const cwd = join(root, `contract-${agent}`);
    mkdirSync(cwd, { recursive: true });
    const record = store.create({ agent, prompt: 'Answer the question', cwd, outputPath: join(cwd, 'answer.tmp'), targetOutputPath: join(cwd, 'answer.md'), ...(agent === 'acp-hq-relay' ? { keepsWork: true as const } : {}) });
    let externalCalls = 0;
    if (agent === 'codex' || agent === 'claude') {
      const fakeSpawn = ((command: string) => {
        externalCalls++;
        if (command !== agent) throw new Error(`wrong CLI: expected ${agent}, observed ${command}`);
        const stdout = new PassThrough(), stderr = new PassThrough(), stdin = new PassThrough();
        const child = Object.assign(new EventEmitter(), { stdout, stderr, stdin, pid: 4243 });
        stdin.on('data', () => {});
        stdin.on('end', () => queueMicrotask(() => {
          // This is the external CLI writing the output file required by the mission protocol.
          writeFileSync(record.outputPath, `answer from ${command}`);
          stdout.write('{"type":"result","subtype":"success"}\n');
          child.emit('close', 0);
        }));
        return child;
      }) as unknown as typeof spawn;
      const accounts = { accounts: () => [{ account: 'sim', homes: [env.CODEX_HOME], credits: false }], pace: () => ({}), hasLogin: () => true, home: () => home };
      await runMissionOutWorker(root, record.missionId, createProcessAgentRunner(root, fakeSpawn, env, accounts), { bodyOrder: () => [agent] });
    } else if (agent === 'agy') {
      const bin = join(cwd, 'bin');
      mkdirSync(bin);
      const marker = join(cwd, 'peer-called');
      writeFileSync(join(bin, 'agy'), `#!${process.execPath}
const fs = require('fs'), readline = require('readline');
const send = x => process.stdout.write(JSON.stringify(x) + '\\n');
readline.createInterface({input: process.stdin}).on('line', line => {
  const m = JSON.parse(line), reply = result => send({jsonrpc:'2.0', id:m.id, result});
  if (m.method === 'initialize') reply({protocolVersion:1, agentCapabilities:{}});
  else if (m.method === 'session/new') reply({sessionId:'sim-session'});
  else if (m.method === 'session/prompt') {
    fs.writeFileSync(${JSON.stringify(marker)}, 'called');
    const update = u => send({jsonrpc:'2.0', method:'session/update', params:{sessionId:'sim-session', update:u}});
    update({sessionUpdate:'tool_call', toolCallId:'sim-tool', title:'inspect', status:'completed', kind:'read'});
    update({sessionUpdate:'agent_message_chunk', content:{type:'text', text:'answer from agy'}});
    reply({stopReason:'end_turn'});
  } else if (m.id !== undefined) reply({});
});
`, { mode: 0o755 });
      // ACP resolves installed adapters before PATH. Pin this scene's fake so an
      // installed host agy cannot escape the simulated boundary.
      const config = getUserConfig();
      await runWithUserConfigSnapshot({ ...config, acp: { ...config.acp, binaryPaths: { ...config.acp.binaryPaths, agy: join(bin, 'agy') } } },
        () => runMissionOutWorker(root, record.missionId, createProcessAgentRunner(root, undefined, { ...env, PATH: `${bin}:${env.PATH}` }), { bodyOrder: () => [agent] }));
      externalCalls = existsSync(marker) ? 1 : 0;
    } else {
      const git = (...args: string[]) => {
        const result = Bun.spawnSync(['git', ...args], { cwd, stderr: 'pipe' });
        if (!result.success) throw new Error(`git ${args[0]} failed: ${result.stderr.toString()}`);
      };
      git('init', '-q');
      git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', 'base', '--allow-empty');
      const fetchRelay = (async (input: RequestInfo | URL) => {
        if (String(input).endsWith('/close')) return Response.json({ parkedEnded: 0 });
        externalCalls++;
        const event = externalCalls === 1
          ? { type: 'tool_call', id: 'tool', name: 'RunShell', args: { command: 'pwd' } }
          : { type: 'text', delta: 'answer from relay' };
        return new Response([JSON.stringify({ admitted: { ref: 'claude:sim' } }), JSON.stringify({ event }), JSON.stringify({ done: true })].join('\n'), { headers: { 'content-type': 'application/x-ndjson' } });
      }) as typeof fetch;
      await runMissionOutWorker(root, record.missionId, undefined, { relay: {
        env: { ...env, ELANOUS_LLM_MODEL: 'hq:claude', ELANOUS_MISSION_RELAY_HOST: 'sim' }, slotsDir: join(cwd, 'slots'),
        relay: { url: () => 'http://hq.invalid', token: () => 'sim', fetch: fetchRelay },
      } });
    }
    if (externalCalls === 0) return `${agent} external hand did not run: expected at least 1 call, observed ${externalCalls}; mission ${JSON.stringify(store.read(record.missionId))}`;
    const actual = shape(store.read(record.missionId));
    if (JSON.stringify(actual) !== JSON.stringify(grokShape)) return `${agent} mission contract differs from grok: expected ${JSON.stringify(grokShape)}, observed ${JSON.stringify(actual)}; error ${JSON.stringify(store.read(record.missionId)?.error)}`;
  }
  return undefined;
}
