import { deepEqual, equal, match, ok } from 'node:assert/strict';
import { join } from 'node:path';
import { installRelayAgent } from '../../../llm/brain-relay/install.js';
import { relayBuild, writeCurrentGen, writePeerInfo } from '../../../llm/brain-relay/resident.js';
import { _resetRelayClientForTest, makeHqRelayProvider } from '../../../llm/brain-relay/client.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELAY-REPLACE-NEVER-DOWN',
  title: 'A failed replacement leaves the relay and its missions answering',
  async run(ctx) {
    for (const persistent of [false, true]) {
      _resetRelayClientForTest();
      const home = join(ctx.universeRoot, persistent ? 'persistent' : 'transient');
      const stateDir = join(home, 'state'), dir = join(stateDir, 'brain-relay');
      let clock = 0, missionClock = 0, attempts = 0, serving = true, transientTurn = true, questions = 0;
      const events: string[] = [];
      const row = (gen: number, pid: number) => ({ pid, gen, buildId: relayBuild().buildId, handoverUrl: `http://127.0.0.1:${gen}`,
        startedAt: new Date(0).toISOString(), mainListening: gen === 1, running: 0, parkedKeys: [], occupancy: { backend: {}, payer: {} }, updatedAt: '', busy: false });
      writeCurrentGen(dir, 1); writePeerInfo(dir, row(1, process.pid));
      const provider = makeHqRelayProvider('agy', { url: () => 'http://127.0.0.1:7841', token: () => 'test-token', capsuleBase: () => 'fixture', log() {},
        now: () => missionClock, sleep: async ms => { missionClock += ms; }, fallback: async () => null,
        fetch: (async () => { questions++; if (transientTurn) { transientTurn = false; throw new Error('connection refused during replacement'); }
          if (!serving) throw new Error('relay down');
          return new Response([{ admitted: { backend: 'agy', ref: 'agy:x', waitedMs: 0 } }, { event: { type: 'text', delta: 'answer' } }, { done: {} }].map(x => JSON.stringify(x)).join('\n'), { headers: { 'content-type': 'application/x-ndjson' } }); }) as unknown as typeof fetch });
      let mission: Promise<string> | undefined;
      const result = await installRelayAgent({ stateDir, home, execPath: 'bun', cliPath: 'eln' }, {
        platform: 'darwin', uid: () => 501, token: 'test-token', now: () => clock, sleep: ms => { clock += ms; },
        probeHandover: url => { const gen = url.endsWith(':1') ? 1 : 2; events.push(`probe ${gen}`); return row(gen, gen === 1 ? process.pid : process.ppid); },
        postHandover: (url, path) => { events.push(`${url.at(-1)} ${path.split('/').at(-1)}`); return { ok: true }; },
        launchctl: ([verb]) => {
          events.push(verb!);
          if (verb === 'bootout') { serving = false; return { status: 0, stderr: '' }; }
          if (verb === 'bootstrap') {
            attempts++;
            if (!mission) mission = (async () => { let text = ''; for await (const e of provider.streamChat!([{ role: 'user', content: 'next turn' }], {})) if (e.type === 'text') text += e.delta; return text; })();
            if (persistent || attempts < 3) return { status: 5, stderr: 'Input/output error' };
            writePeerInfo(dir, row(2, process.ppid));
          }
          return { status: 0, stderr: '' };
        },
      });
      equal(await mission, 'answer');
      equal(questions, 2);
      ok(serving, 'old relay must remain serving');
      if (persistent) { equal(result.ok, false); match(result.detail, /bootstrap failed.*Input\/output error/); ok(attempts > 1); deepEqual(events.filter(x => x.includes('yield') || x === 'bootout'), []); }
      else { equal(result.ok, true); equal(attempts, 3); ok(events.indexOf('probe 2') >= 0 && events.indexOf('probe 2') < events.indexOf('1 yield'), 'new relay answers before old yields'); deepEqual(events.filter(x => x.includes('yield') || x.includes('take') || x.includes('confirm')), ['1 yield', '2 take', '1 confirm']); }
      ctx.recorder.event('relay.replacement', { persistent, attempts, questions, ok: result.ok });
    }
    return { ok: true };
  },
}];
