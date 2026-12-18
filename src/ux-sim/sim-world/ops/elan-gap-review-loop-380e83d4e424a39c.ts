import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { readReviewLoopState } from '../../../kit/review-loop/index.js';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentPorts } from '../../../loop-agent/runtime.js';
import { createReviewLoopBody, liveReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-GAP-REVIEW-LOOP-380E83D4E424A39C',
  title: 'Review loop records the r5 breach for #44178 and can request permission again',
  async run(ctx) {
    const stateRoot = join(ctx.universeRoot, 'state');
    const config = join(ctx.universeRoot, 'config');
    const traffic = join(config, 'traffic.json');
    const previous = getElanousConfigDirOverride();
    const source = getElanousConfigDirOverrideSource();
    const signal = process.env.ELANOUS_TRAFFIC_SIGNAL;
    const phase = process.env.ELANOUS_PHASE_OFF;
    try {
      setElanousConfigDir(config);
      process.env.ELANOUS_TRAFFIC_SIGNAL = traffic;
      process.env.ELANOUS_PHASE_OFF = '1';
      const head = 'ab'.repeat(20);
      mkdirSync(join(config, 'review-results'), { recursive: true });
      writeFileSync(join(config, 'review-results', 'review-loop-breaker-44178.json'), JSON.stringify({ head, reason: 'review-cap-exceeded' }));
      writeFileSync(traffic, '{"reviewOverCapAllow":[]}');
      const card = loadCard('review-loop');
      const home = agentHome(stateRoot, 'review-loop');
      const mail: string[] = [];
      const starts: number[] = [];
      const missing: string[] = [];
      const tables: string[] = [];
      const body = createReviewLoopBody({ stateRoot, card }, {
        overCap: liveReviewLoopDeps({ stateRoot, card }).overCap,
        landRows: () => [{ at: '2026-12-17T00:00:00Z', pr: 44178, head, event: 'decision', cls: 'review-required' }],
        decide: pr => ({ pr, primary: 'terra', reviewer: 'terra', order: ['terra'], fallback: [], blocked: {},
          claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: 'terra' }),
        freeSlots: () => 1, result: () => null, alive: () => true, logTail: () => '',
        start: pr => { starts.push(pr); return { ok: true, token: 'slot', pid: 76543 }; },
        release() {}, heartbeat() {}, stop: () => true, writeTriage: () => true,
        post(key, to, text, kind) {
          mail.push([key, to, kind, text].join(' '));
          return mail.length;
        },
      });
      const ports: AgentPorts = {
        memory: fileAgentMemory(stateRoot, card.id, card.supervisor),
        post: () => null, beat() {}, speak() {}, llm: null,
        elanOrgans: existence => ({
          existence, agentId: 'review-loop', receipt() {},
          contract: { missing: row => { missing.push(row.organ); } },
          brain: () => ({ model: 'sim', async complete(_system, user) {
            const table = user.split('## 고를 수 있는 것')[1]?.split('\n## ')[0] ?? '';
            tables.push(table);
            const row = /^- over-cap-note (44178@abababababab) — .*reviewOverCapAllow/mu.exec(table);
            return { model: 'sim', text: JSON.stringify(row
              ? { picks: [{ action: 'over-cap-note', target: row[1], why: 'Request an OP exception' }], missing: [] }
              : { picks: [], missing: [{ organ: 'over-cap-note', why: 'No way to request permission for #44178' }] }) };
          } }),
        }),
      };
      const tick = async (time: string) => (await supervisorTick(card, body, ports, new Date(time))).report;
      const first = await tick('2026-12-17T00:05:00Z');
      const noted = readReviewLoopState(home);
      const repeat = await tick('2026-12-17T01:06:00Z');
      const before = readReviewLoopState(home).kpi?.review_waiting;
      const detail = () => JSON.stringify({ first, repeat, mail, tables, missing, starts, before });
      if (noted.kpi?.review_waiting !== 1 || !noted.overCapNoted?.includes('44178@abababababab')
        || !mail[0]?.startsWith('review-loop:over-cap:44178@abababababab OP info ') || !mail[0].includes('#44178') || !mail[0].includes('reviewOverCapAllow'))
        return simWorldFailure('Expected one recorded r5 breach', detail());
      if (before !== 1 || starts.length || tables.length !== 1 || missing.includes('over-cap-note')
        || !mail[1]?.startsWith('review-loop:over-cap-request:44178@abababababab OP request ') || !mail[1].includes('#44178') || !mail[1].includes('reviewOverCapAllow'))
        return simWorldFailure('Repeat breach needs an executable permission request', detail());

      // Only OP can grant the requested exception. The same breaker stays in place.
      writeFileSync(traffic, '{"reviewOverCapAllow":[44178]}');
      await tick('2026-12-17T01:08:00Z');
      const after = readReviewLoopState(home).kpi?.review_waiting;
      ctx.recorder.event('review-cap', { before, after, starts, missing, mail });
      if (after !== 0 || starts.join() !== '44178' || mail.length !== 2)
        return simWorldFailure('Expected one review after OP approval and zero waiting', detail());
      return { ok: true };
    } finally {
      if (previous === undefined) resetElanousConfigDir();
      else setElanousConfigDir(previous, source);
      if (signal === undefined) delete process.env.ELANOUS_TRAFFIC_SIGNAL;
      else process.env.ELANOUS_TRAFFIC_SIGNAL = signal;
      if (phase === undefined) delete process.env.ELANOUS_PHASE_OFF;
      else process.env.ELANOUS_PHASE_OFF = phase;
    }
  },
}];
