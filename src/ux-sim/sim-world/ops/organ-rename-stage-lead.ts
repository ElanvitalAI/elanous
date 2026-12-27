// ORGAN-RENAME-STAGE-LEAD — the four stage owners answer to GATE-LEAD · REVIEW-LEAD · JUDGE-LEAD · LAND-LEAD.
// The real resolver (`src/loop-agent/organ-id.ts`) runs twice against fixture worlds in ctx.universeRoot:
// once on the shipped liaison-map (repair on → every name resolves to its seat) and once on a copy with the four
// «-LEAD» aliases removed (repair off → the names are unknown, which is the RED state this scene must catch).
import { equal, notEqual, throws } from 'node:assert/strict';
import { copyFileSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadAuthority } from '../../../kit/elan-organ/rx-sub-hook.js';
import { loadSelfAuthority, selfBreachLogPath } from '../../../kit/elan-organ/self-breach-act.js';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome } from '../../../loop-agent/memory.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = join(import.meta.dir, '../../../..');
const NAMES = ['GATE-LEAD', 'REVIEW-LEAD', 'JUDGE-LEAD', 'LAND-LEAD'] as const;

// Independent literals: the seat each stage-owner name must reach.
const SEATS: Record<(typeof NAMES)[number], string> = {
  'GATE-LEAD': 'GATE-DESK',
  'REVIEW-LEAD': 'REVIEW-LOOP',
  'JUDGE-LEAD': 'REVIEW-LOOP',
  'LAND-LEAD': 'TRAIN-MANAGER',
};

const STAGES = [
  { canonical: 'GATE-DESK', lead: 'GATE-LEAD', oldAliases: [] as readonly string[], authKey: 'gate-room-request', dir: 'gate-desk', hasCard: false },
  { canonical: 'REVIEW-LOOP', lead: 'REVIEW-LEAD', oldAliases: [] as readonly string[], authKey: 'review-direction', dir: 'review-loop', hasCard: true },
  { canonical: 'REVIEW-LOOP', lead: 'JUDGE-LEAD', oldAliases: ['JUDGE-BUTLER'] as readonly string[], authKey: 'judge-review-core-request', dir: 'review-loop', hasCard: true },
  { canonical: 'TRAIN-MANAGER', lead: 'LAND-LEAD', oldAliases: [] as readonly string[], authKey: 'land-order-pin', dir: 'train-manager', hasCard: true },
] as const;

type Resolver = { organId: (v: string) => string };

async function fixture(root: string, name: string, mapText: string): Promise<Resolver> {
  const dir = join(root, name);
  mkdirSync(join(dir, 'src/loop-agent'), { recursive: true });
  mkdirSync(join(dir, 'graphs/policies'), { recursive: true });
  symlinkSync(join(REPO, 'node_modules'), join(dir, 'node_modules'));
  copyFileSync(join(REPO, 'src/loop-agent/organ-id.ts'), join(dir, 'src/loop-agent/organ-id.ts'));
  writeFileSync(join(dir, 'graphs/policies/liaison-map.yaml'), mapText);
  return await import(join(dir, 'src/loop-agent/organ-id.ts')) as Resolver;
}

// Repair off = the four stage-owner aliases are gone from the alias lists (the main addresses stay).
function withoutLeadAliases(text: string): string {
  return text.split('\n').map(line => !/\baliases: \[/.test(line) ? line
    : line.replace(/aliases: \[([^\]]*)\]/, (_m, list: string) => {
      const kept = list.split(',').map(s => s.trim()).filter(s => s && !(NAMES as readonly string[]).includes(s));
      return `aliases: [${kept.join(', ')}]`;
    })).join('\n');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ORGAN-RENAME-STAGE-LEAD',
    title: 'Stage owners resolve to GATE-LEAD REVIEW-LEAD JUDGE-LEAD LAND-LEAD',
    async run(ctx) {
      const shipped = readFileSync(join(REPO, 'graphs/policies/liaison-map.yaml'), 'utf8');
      const on = await fixture(ctx.universeRoot, 'repair-on', shipped);
      const off = await fixture(ctx.universeRoot, 'repair-off', withoutLeadAliases(shipped));

      for (const name of NAMES) {
        const got = on.organId(name.toLowerCase());
        ctx.recorder.event('organ.resolve', { name, seat: got, repair: 'on' });
        if (got !== SEATS[name]) return simWorldFailure(`${name} resolved to ${got}, want ${SEATS[name]}`);
      }

      // Repair off must be RED: every stage-owner name stays an unknown address.
      for (const name of NAMES) {
        const got = off.organId(name);
        ctx.recorder.event('organ.resolve', { name, seat: got, repair: 'off' });
        notEqual(got, SEATS[name], `${name} still resolves with the aliases removed — the scene cannot see the repair`);
        equal(got, name);
      }

      // Mail, self-breach ledger, coordinator-authority owner, and loop-agents directory all resolve to the same owner.
      const store = new MsgStore(':memory:');
      try {
        for (const stage of STAGES) {
          for (const alias of [stage.lead, ...stage.oldAliases]) {
            const body = `Check ${alias}`;
            store.post({ from: 'TC', to: alias, body });
            const got = store.list(stage.canonical).map(m => [m.to, m.body]);
            if (!got.some(([to, b]) => to === stage.canonical && b === body)) {
              return simWorldFailure(`${alias} mail did not resolve to ${stage.canonical}: ${JSON.stringify(got)}`);
            }
            const aliasMail = store.list(alias).map(m => [m.to, m.body]);
            if (!aliasMail.some(([to, b]) => to === stage.canonical && b === body)) {
              return simWorldFailure(`${alias} mailbox mismatch: ${JSON.stringify(aliasMail)}`);
            }
            equal(selfBreachLogPath(ctx.universeRoot, alias), selfBreachLogPath(ctx.universeRoot, stage.canonical),
              `${alias} self-breach ledger must match ${stage.canonical}`);
          }
          equal(agentHome(ctx.universeRoot, stage.lead), join(ctx.universeRoot, 'loop-agents', stage.dir),
            `${stage.lead} loop-agents dir must match ${stage.dir}`);
          equal(agentHome(ctx.universeRoot, stage.canonical), join(ctx.universeRoot, 'loop-agents', stage.dir),
            `${stage.canonical} loop-agents dir must match ${stage.dir}`);
          if (stage.hasCard) {
            equal(loadCard(stage.lead.toLowerCase()).address, stage.canonical,
              `${stage.lead} card address must match ${stage.canonical}`);
          }
          equal(loadSelfAuthority('tc', stage.authKey)?.owner, stage.canonical,
            `coordinator-authority self owner for ${stage.authKey} must be ${stage.canonical}`);
          equal(loadAuthority('tc', stage.authKey)?.owner, stage.canonical,
            `coordinator-authority owner for ${stage.authKey} must be ${stage.canonical}`);
        }
      } finally { store.close(); }
      equal(loadCard('land-lead').address, 'TRAIN-MANAGER');
      throws(() => loadCard('land-lead', join(ctx.universeRoot, 'no-land-card')), /no card/);
      return { ok: true };
    },
  },
];
