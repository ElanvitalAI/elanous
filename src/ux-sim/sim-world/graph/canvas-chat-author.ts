import { authorGraph } from '../../../graph-v2/author/author.js';
import { checkScope } from '../../../graph-v2/author/scope-lock.js';
import type { SimWorldScenario } from '../types.js';

export const canvasGraph = `apiVersion: elanous.dev/graph/v2
graph: { id: canvas-chat, version: 1.0.0, layer: flow, purpose: Telegram links to Slack }
entry: fetch
terminal: [done]
nodes:
  - { id: fetch, type: gate }
  - { id: summarize, type: gate }
  - { id: route, type: gate }
  - { id: notify, type: gate }
edges:
  - { from: fetch, to: summarize }
  - { from: summarize, to: route }
  - { from: route, on: outcome, map: { ok: notify } }
  - { from: notify, to: done }
`;
const reply = (text: string) => `\`\`\`yaml\n${text}\n\`\`\``;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CANVAS-CHAT-AUTHOR', title: 'Canvas chat authors a scoped v2 graph',
  async run(ctx) {
    let calls = 0;
    const prompts: string[] = [];
    let candidate = canvasGraph;
    const deps = { callLLM: async (prompt: string) => { calls++; prompts.push(prompt); return reply(candidate); } };
    ctx.recorder.step('full-draft');
    const initial = await authorGraph({ request: '텔레그램 링크 요약 → 슬랙' }, deps);
    ctx.recorder.event('author.full', { applicable: initial.applicable, checks: initial.checks });
    if (!initial.applicable || calls !== 1) return { ok: false, reason: `full draft failed: ${initial.reasons.join('; ')}`, diff: 'full draft failed' };
    // 출처: 내부 문서 `WORKFLOW-CANVAS` §7a — 저작 문이 재시도 1회를 쥐고, 엔진 자체 재시도는 끈다
    candidate = canvasGraph.replace('id: notify, type: gate', 'id: notify, type: gate, max_visits: 2');
    calls = 0;
    ctx.recorder.step('scope-lock');
    const scoped = await authorGraph({ request: '이 구간을 병렬로', currentYaml: canvasGraph, scope: { nodeIds: ['fetch', 'summarize', 'route'] } }, deps);
    ctx.recorder.event('author.scope', { check: scoped.checks.scope, calls });
    if (scoped.applicable || scoped.checks.scope.reason !== '범위 밖 변경 1건' || calls !== 2) return { ok: false, reason: 'outside edit accepted', diff: 'outside edit accepted' };
    const renamed = canvasGraph.replace('ok: notify', 'done: notify');
    if (checkScope(canvasGraph, renamed, ['fetch', 'summarize', 'route']).pass) return { ok: false, reason: 'boundary rename accepted', diff: 'boundary rename accepted' };
    candidate = '[invalid'; calls = 0; prompts.length = 0;
    ctx.recorder.step('invalid-yaml');
    const invalid = await authorGraph({ request: 'bad' }, deps);
    ctx.recorder.event('author.retry', { calls, reasons: invalid.reasons });
    if (invalid.applicable || calls !== 2 || !prompts[1]?.includes('schema:')) return { ok: false, reason: 'invalid YAML retry failed', diff: 'invalid YAML retry failed' };
    return { ok: true };
  },
}];
