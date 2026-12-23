import assert from 'node:assert/strict';
import { mkdirSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { BrainDoor, type DoorIo } from '../../../kit/brain-door/index.js';
import { nextRelayBrain } from '../../../kit/fleet-conductor/mission-brain.js';
import type { SimWorldScenario } from '../types.js';

const NOW = Date.parse('2026-12-23T01:30:00Z');
const END = Date.parse('2026-12-26T21:58:00Z');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50245-2',
  title: 'nextRelayBrain evaluates the relay backend actual route and quota pool, not provider alone',
  async run({ universeRoot }) {
    mkdirSync(universeRoot, { recursive: true });
    const ledger = join(universeRoot, 'door.jsonl');
    const row = (provider: string, account: string, usedPercent: number) => ({
      provider, account, usedPercent, resetsAt: END, observedAtMs: NOW, status: 'ok',
    });
    const io: DoorIo = {
      ledgerPath: ledger,
      now: () => NOW,
      buildFacts: () => ({
        curvePolicy: null,
        defaultCapPct: 95,
        caps: { 'codex:team': 100, 'codex:third': 100, 'grok:default': 80 },
        usage: [
          row('agy', 'Gemini Models', 8),
          row('agy', 'Claude and GPT models', 100),
          row('claude', 'all models', 37),
          row('codex', 'team', 100),
          row('codex', 'third', 100),
          row('grok', 'default', 80),
        ],
        pace: {
          'agy:Gemini Models': { state: 'even', endMs: END, ratio: 0.4 },
          'agy:Claude and GPT models': { state: 'hot', endMs: END, ratio: 1.5 },
          'claude:all models': { state: 'even', endMs: END, ratio: 0.9 },
        },
        routerUses: {},
        routerRoutes: {},
      }),
      gradeSteps: () => [],
      append: f => { appendFileSync(ledger, `${JSON.stringify(f)}\n`); },
    };
    const door = new BrainDoor(io);
    for (const p of ['agy', 'claude']) door.signin('hq', p, true, 'sim');

    // Relay backend `agy-claude` runs `agy-claude-acp` (pool: `Claude and GPT models` at 100% cap),
    // while `agy:Gemini Models` is only at 8%. Matching by provider alone would pick `agy-claude`!
    const relaysWithFullPool = [
      { id: 'agy-claude', provider: 'agy', route: 'agy-claude-acp' },
      { id: 'claude', provider: 'claude', route: 'claude-acp' },
    ];
    const picked = nextRelayBrain([{ id: 'codex', why: 'saturated' }], door, relaysWithFullPool, 'hq');
    assert.equal(picked?.id, 'claude', `expected claude when agy-claude pool is 100%, got ${JSON.stringify(picked)}`);

    // When the relay backend runs `relay.agy` (pool: `Gemini Models` at 8%), it IS admitted.
    const relaysWithOpenPool = [
      { id: 'agy', provider: 'agy', route: 'relay.agy' },
      { id: 'claude', provider: 'claude', route: 'claude-acp' },
    ];
    const openPicked = nextRelayBrain([{ id: 'codex', why: 'saturated' }], door, relaysWithOpenPool, 'hq');
    assert.equal(openPicked?.id, 'agy', `expected agy when relay.agy pool is 8%, got ${JSON.stringify(openPicked)}`);

    return { ok: true };
  },
}];
