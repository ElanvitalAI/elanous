import { copyFileSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import { supervisorDef } from '../../../loop-agent/v3/supervisor.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const copied = new Set(['src/loop-agent/v3/review-loop-kind.ts', 'src/agent-substrate/review-runner-guard.ts', 'src/kit/stage-slots/live.ts']);

// Mirror only the directories on the product import path; all other modules resolve to the checkout.
function mirror(source: string, target: string, path = ''): void {
  mkdirSync(target, { recursive: true });
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const rel = path ? `${path}/${entry.name}` : entry.name;
    const from = join(source, entry.name), to = join(target, entry.name);
    if (copied.has(rel)) copyFileSync(from, to);
    else if (entry.isDirectory() && [...copied].some(p => p.startsWith(`${rel}/`))) mirror(from, to, rel);
    else symlinkSync(from, to);
  }
}

function forbiddenReferences(root: string): string[] {
  const hits: string[] = [];
  const needle = ['heavy', 'slot', 'review', 'cap'].join('-');
  function visit(dir: string): void {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== '_archive' && entry.name !== 'tests' && entry.name !== 'test') visit(path);
      } else if (entry.isFile() && !/\.(?:test|spec)\.[^.]+$/.test(entry.name) && readFileSync(path).includes(Buffer.from(needle))) hits.push(path.slice(root.length + 1));
    }
  }
  visit(join(root, 'src'));
  visit(join(root, 'graphs'));
  return hits;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-CAP-ONE-SOURCE',
  title: 'Review concurrency uses guardian stage-slots with YAML fallback',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'checkout');
    mirror(join(repo, 'src'), join(root, 'src'), 'src');
    symlinkSync(join(repo, 'node_modules'), join(root, 'node_modules'));
    const policyPath = join(root, 'graphs/policies/stage-slots.yaml');
    mkdirSync(dirname(policyPath), { recursive: true });
    const yaml = readFileSync(join(repo, 'graphs/policies/stage-slots.yaml'), 'utf8');
    const fixture = yaml.replace(/(\n  review:\n[\s\S]*?\n    start:)\s*\d+/, '$1 3');
    if (fixture === yaml) return { ok: false, diff: 'could not construct YAML review start fixture' };
    writeFileSync(policyPath, fixture);
    const { createReviewLoopBody, liveReviewLoopDeps } = await import(join(root, 'src/loop-agent/v3/review-loop-kind.ts')) as typeof import('../../../loop-agent/v3/review-loop-kind.js');
    const { ReviewSlotLedger } = await import(join(root, 'src/agent-substrate/review-runner-guard.ts')) as typeof import('../../../agent-substrate/review-runner-guard.js');
    const observedAt = new Date('2026-12-07T03:05:00.000Z');
    const { card, graph, policies, refused } = supervisorDef(loadCard('review-loop'));
    if (refused || !graph) return { ok: false, diff: `review loop unavailable: ${refused}` };
    for (const [name, occupied, stale, expected] of [['fresh-empty', 0, false, 20], ['fresh-seven-free', 13, false, 7], ['stale-yaml', 0, true, 3]] as const) {
      const stateRoot = join(ctx.universeRoot, name);
      const slotRoot = join(stateRoot, 'slots');
      const snapshot = join(stateRoot, 'loop-agents/guardian/stage-slots.json');
      mkdirSync(dirname(snapshot), { recursive: true });
      mkdirSync(slotRoot, { recursive: true });
      writeFileSync(snapshot, JSON.stringify({ at: stale ? '2026-12-06T03:05:00.000Z' : observedAt.toISOString(), stages: { review: { cap: 20, why: 'fixture' } } }));
      const retiredFile = join(stateRoot, `${['heavy', 'slot', 'review', 'cap'].join('-')}.txt`);
      writeFileSync(retiredFile, '19');
      const priorCapFile = process.env.ELANOUS_REVIEW_CAP_FILE;
      process.env.ELANOUS_REVIEW_CAP_FILE = retiredFile;
      try {
        const ledger = new ReviewSlotLedger({ root: slotRoot, stateRoot, now: () => observedAt.getTime(), host: 'fixture', pid: process.pid, pidAlive: () => true });
        for (let i = 0; i < occupied; i++) {
          const result = ledger.acquire({ pr: String(9000 + i), head: 'b'.repeat(40), seat: 'fixture', engine: 'fixture' });
          if (result.status !== 'acquired') return { ok: false, diff: `${name}: could not occupy slot: ${result.status}` };
        }
        const started: string[] = [];
        const live = liveReviewLoopDeps({ stateRoot, card }, { slotRoot, now: () => observedAt.getTime(), resolveRepo: () => ({ root: null, slug: null }), spawnReview: args => { started.push(args[2]!); return { pid: process.pid, unref() {} }; } });
        const body = createReviewLoopBody({ stateRoot, card }, { ...live,
          landRows: () => Array.from({ length: 30 }, (_, i) => ({ pr: i + 1, head: 'a'.repeat(40), at: observedAt.toISOString(), event: 'decision', cls: 'review-required' })),
          decide: pr => ({ pr, primary: 'terra', reviewer: null, order: ['terra'], fallback: [], blocked: {}, claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: '' }),
          authorFamilies: () => [], landQueueP0: () => new Set(), judgeRequests: () => [], trainRequests: () => [], result: () => null, overCap: () => null,
        });
        const free = live.freeSlots();
        const report = await tickAgent(card, body, { memory: fileAgentMemory(stateRoot, card.id, card.supervisor), post: () => null, beat: () => {} }, observedAt, { graph, policies });
        ctx.recorder.event('review-cap.tick', { name, free, started: started.length, acted: report.acted.length });
        if (free !== expected || started.length !== expected || report.acted.length !== expected || new Set(started).size !== expected) return { ok: false, diff: `${name}: expected ${expected}, free ${free}, started ${started.length}, acted ${report.acted.length}` };
      } finally {
        if (priorCapFile === undefined) delete process.env.ELANOUS_REVIEW_CAP_FILE;
        else process.env.ELANOUS_REVIEW_CAP_FILE = priorCapFile;
      }
    }
    const hits = forbiddenReferences(repo);
    ctx.recorder.event('review-cap.retired-references', { hits });
    if (hits.length) return { ok: false, diff: `retired cap references: ${hits.join(', ')}` };
    return { ok: true };
  },
}];
