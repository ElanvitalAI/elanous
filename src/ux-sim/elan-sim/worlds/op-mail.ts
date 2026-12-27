// The OP organ's resident captain is steward-mail. Run its real mail door and tick in an isolated universe.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsgStore, type MessageEnvelope } from '../../../msg/msg-store.js';
import { readCosDoorPolicy } from '../../../kit/mail-door/cos-door.js';
import { world } from '../../sim-world/supervisors/cos-parity.js';
import { cosBaseline } from './op-cos-baselines.js';
import type { ElanSimScene } from '../scene.js';
import type { ElanSimEvent, ElanSimTickRow } from '../run.js';
import { isObj, onlyKeys, nonNegInt, WorldSpecError, type WorldContext, type WorldResult } from './index.js';

export async function runOpMailWorld(scene: ElanSimScene, ctx: WorldContext): Promise<WorldResult> {
  const input = scene.world!;
  onlyKeys(input, ['mail', 'elapsed_min', 'breach_queue', 'denied_argv'], 'op mail');
  const breachQueue = input.breach_queue === undefined ? undefined : nonNegInt(input.breach_queue, 'breach_queue');
  if (breachQueue !== undefined && breachQueue > 100) throw new WorldSpecError('breach_queue exceeds 100');
  if (input.denied_argv !== undefined && (!Array.isArray(input.denied_argv) || input.denied_argv.length === 0 || input.denied_argv.some(x => typeof x !== 'string'))) throw new WorldSpecError('denied_argv must be a nonempty string list');
  if (!Array.isArray(input.mail) || input.mail.length === 0) throw new WorldSpecError('mail must be a nonempty list');
  const elapsed = nonNegInt(input.elapsed_min ?? 0, 'elapsed_min');
  const policy = readCosDoorPolicy(join(ctx.repoRoot, 'graphs/policies/cos-door.yaml'));
  if (!policy) throw new WorldSpecError('COS door policy unreadable or invalid');
  const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), 'op-mail-'));
  const w = world({ universeRoot: root }, 'state', { hands: ['TC', 'GUARDIAN'], jev: () => null });
  const door = new MsgStore(w.storePath, { cosDoor: { policy, stewardAgeMs: () => 60_000 } });
  try {
    const ids: number[] = [];
    let crown = 0; let routine = 0; let delegated = 0;
    for (const item of input.mail) {
      if (!isObj(item)) throw new WorldSpecError('mail item must be a mapping');
      onlyKeys(item, ['from', 'kind', 'intent', 'body', 'refs', 'crownDirective', 'count'], 'mail item');
      if (typeof item.from !== 'string' || typeof item.kind !== 'string' || typeof item.body !== 'string'
        || (item.intent !== undefined && typeof item.intent !== 'string') || (item.crownDirective !== undefined && typeof item.crownDirective !== 'string')
        || (item.refs !== undefined && (!Array.isArray(item.refs) || item.refs.some(ref => typeof ref !== 'string')))) throw new WorldSpecError('invalid mail item');
      const count = nonNegInt(item.count ?? 1, 'mail.count');
      if (count > 100) throw new WorldSpecError('mail.count exceeds 100');
      for (let i = 0; i < count; i++) {
        const envelope = { from: item.from, to: 'OP', kind: item.kind, body: `${item.body} ${i}`, ...(item.intent ? { intent: item.intent } : {}),
          ...(item.refs ? { refs: item.refs } : {}), ...(item.crownDirective ? { crownDirective: item.crownDirective } : {}) } as MessageEnvelope;
        ids.push(door.post(envelope, { dedupe: false }).id);
      }
      if (item.crownDirective) crown += count;
      if (item.intent === 'info') routine += count;
      if (Array.isArray(item.refs) && item.refs.some(ref => ref.startsWith('voice-folded:llm:'))) delegated += count;
    }
    const { report } = await w.tick(elapsed);
    if (report.failed.length || report.refused.length) throw new Error(`COS tick failed: ${report.failed.join(', ')} ${report.refused.join(', ')}`);
    const cards = w.store.list('OP', 0, 1000, { includeAcked: true });
    const digests = cards.filter(m => m.from === 'COS' && m.refs?.includes('steward-mail:card'));
    const direct = ids.filter(id => w.store.getMessage(id)?.to === 'OP');
    const actions = [
      ...digests.map(() => ({ row: 'digest', line: 'COS digest sent to OP' })),
      ...direct.map(() => ({ row: 'direct-op', line: 'Original delivered directly to OP' })),
      ...report.acted.filter(a => a.startsWith('delegate:')).map(() => ({ row: 'delegate', line: 'COS delegated to owner' })),
    ];
    const events: ElanSimEvent[] = actions.map(a => ({ tick: 1, kind: 'acted', row: a.row, detail: a.line }));
    events.push(...await cosBaseline(root, breachQueue, input.denied_argv as string[] | undefined));
    actions.push(...events.filter(e => e.kind === 'acted' && e.row && !actions.some(a => a.row === e.row)).map(e => ({ row: e.row!, line: e.detail })) );
    const tick: ElanSimTickRow = { tick: 1, at: scene.start, woke: true, judgement: 'COS mail tick', kpi: { name: 'digest', value: digests.length, ok: null },
      actions, refused: [], events, resources: { brainCalls: 0, costUsd: 0 } };
    return { kind: 'organ:op-mail', ticks: [tick], events, warnings: [], behaviorFacts: [{ crown_mail: crown, digest_due: routine, delegated_mail: delegated }] };
  } finally { door.close(); w.close(); rmSync(root, { recursive: true, force: true }); }
}
