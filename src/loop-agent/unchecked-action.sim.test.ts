import { test, expect } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseCard } from './card.js';
import { fileAgentMemory } from './memory.js';
import { tickAgent, PARK_RETRY_H, type AgentBody, type AgentPorts } from './runtime.js';

const yaml = `runtime: v2
id: unchecked-toy
address: UNCHECKED-TOY
supervisor: OP
soul: { name: Toy, role: test, temperament: short, values: [evidence] }
subject: toys
goal: fix toys
kpi: { name: toys, at_most: 0 }
done_when: [toys == 0]
rights: { actions: [toyfix], never_auto: [], max_per_tick: 10, cooldown_min: 0 }
wake: { events: [toy], max_wait_min: 1 }
escalate_after_min: 600
`;

test('unchecked successes park only their subject, report once, and retry after the pause', async () => {
  const card = parseCard(yaml, 'test');
  const memory = fileAgentMemory(mkdtempSync(join(tmpdir(), 'unchecked-')), card.id, card.supervisor);
  const reports: string[] = []; const calls: string[] = [];
  let helpful = false; let unreadable = false; let value = 0;
  const ports: AgentPorts = { memory, beat: () => {}, post: (_key, to, body) => { if (to === 'OP' && body.includes('ok but unchanged')) reports.push(body); return 1; } };
  const body: AgentBody = {
    observe: () => ({ kpi: 2, subjects: ['a', 'b'].map(id => ({ id, kind: 'toy', summary: id === 'b' ? String(value) : 'stuck' })), facts: [], ...(unreadable ? { unreadable: 'offline' } : {}) }),
    plan: obs => obs.subjects.map(s => ({ action: 'toyfix', target: s.id, why: 'test' })),
    actions: { toyfix: { describe: 'fix', run: target => { calls.push(target); if (target === 'b' && helpful) value++; return { ok: true, line: 'ok' }; } } },
  };
  const start = Date.parse('2026-12-31T00:00:00Z');
  const tick = (minutes: number) => tickAgent(card, body, ports, new Date(start + minutes * 60_000));
  helpful = true;
  for (let i = 0; i < 5; i++) await tick(i);
  expect(calls.filter(x => x === 'a')).toHaveLength(3);
  expect(calls.filter(x => x === 'b')).toHaveLength(5);
  expect(reports).toHaveLength(1);
  expect(reports[0]).toContain('toyfix · a');
  for (let i = 0; i < 3; i++) expect(reports[0]).toContain(new Date(start + i * 60_000).toISOString());
  await tick(3 + PARK_RETRY_H * 60);
  expect(calls.filter(x => x === 'a')).toHaveLength(4);
  expect(reports).toHaveLength(1);
  unreadable = true;
  await tick(4 + PARK_RETRY_H * 60);
  expect(calls.filter(x => x === 'a')).toHaveLength(4);
});
