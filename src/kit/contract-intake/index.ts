// Structured mail only. The board's BEGIN IMMEDIATE holds the OS writer lock across
// admission, durable undo, mutation and read-back. An interrupted reservation still
// consumes room. Undo checks the last contract event, never restores a whole cell.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parse } from 'yaml';
import type { Message } from '../../msg/msg-store.js';
import { releaseLedgerRoot, sameInstanceRoot } from '../../instance/resolve.js';
import { agentHome } from '../../loop-agent/memory.js';
import { rightsTurnSpecOf } from '../../loop-agent/v3/rights-turn-kind.js';
import { cellDoor, devVersion, type ChecklistItem } from '../../release-loop/checklist.js';
import * as board from '../../release-loop/feature-store.js';
import { security4Hits } from '../../judge-butler/done-when.js';
import { admitBoardCells, cellContractOf } from '../fleet-conductor/index.js';
import { loadFleetConductorPolicy } from '../fleet-conductor/graph-nodes.js';
import { elanGoalContract } from '../fleet-conductor/external-goal.js';
import type { GoalContract } from '../goal-contract/index.js';

interface Policy {
  mode: string; senders: string[]; per_hour_max: number; ledger: string; verify: string; undo: string;
}
interface Row {
  kind: 'undo' | 'act' | 'reverted' | 'needs-contract' | 'refused';
  at: string; msg: number; version: string; cell: string; receipt: string; why: string; draft?: GoalContract;
}
type Mail = Pick<Message, 'id' | 'from' | 'to' | 'refs' | 'intent' | 'kind'>;

export function contractPolicy(agent: string, address: string): Policy | null {
  const spec = rightsTurnSpecOf(agent);
  const key = spec.pull?.contract;
  if (!key) return null;
  const [file, section] = spec.rights.split('#');
  const rights = parse(readFileSync(join(import.meta.dir, '../../..', file!), 'utf8'))[section!];
  const p: Policy = rights[key];
  if (rights.agent !== address || p?.mode !== 'act' || p.verify !== 'conductor-admission' || p.undo !== 'contract-undo'
    || !Number.isSafeInteger(p.per_hour_max) || p.per_hour_max < 0 || !Array.isArray(p.senders)
    || !/^[\w-]+\.jsonl$/u.test(p.ledger)) throw Error('invalid contract intake policy');
  return p;
}

function sensitive(item: ChecklistItem, refs: readonly string[]) {
  const text = [item.title, item.body, item.doneCriterion, ...(item.refs ?? []), ...refs].join(' ');
  return item.contract?.core.some(row => row.security4 !== 'none' && row.security4 !== 'unknown')
    || refs.some(ref => /^security4(?:$|:(?!none$))/iu.test(ref))
    || /\bsecurity4\b(?!["']?\s*[:=]\s*["']?none\b)/iu.test(text)
    || security4Hits(item.dataPointer?.paths ?? []).length > 0
    || security4Hits(text.match(/[\w.-]+(?:\/[\w.-]+)+/gu) ?? []).length > 0;
}

export function contractMail(agent: string, address: string, root: string, now: Date, mail: Mail) {
  const p = contractPolicy(agent, address);
  if (!p || mail.to !== address) return null;
  const home = agentHome(root, agent);
  mkdirSync(home, { recursive: true });
  const ledger = join(home, p.ledger);
  const rows = (): Row[] => {
    if (!existsSync(ledger)) return [];
    return readFileSync(ledger, 'utf8').split('\n').filter(Boolean).map(line => {
      const row: Row = JSON.parse(line);
      if (!row.receipt || !Number.isFinite(Date.parse(row.at)) || !['undo', 'act', 'reverted', 'needs-contract', 'refused'].includes(row.kind))
        throw Error('invalid contract ledger row');
      return row;
    });
  };
  const refs = mail.refs ?? [];
  const one = (prefix: string) => {
    const values = refs.filter(ref => ref.startsWith(prefix));
    return values.length === 1 ? values[0]!.slice(prefix.length) : '';
  };
  const undo = one(p.undo + ':');
  let version = one('version:');
  let cell = one('cell:');
  const receipt = undo || randomUUID();
  const at = now.toISOString();
  const log = (kind: Row['kind'], why: string, draft?: GoalContract) => {
    const row: Row = { kind, at, msg: mail.id, version, cell, receipt, why, draft };
    appendFileSync(ledger, JSON.stringify(row) + '\n', { flush: true });
    return { reply: [kind, version, cell, why, receipt].join(' · '), refs: [`contract-receipt:${receipt}`] };
  };
  if (!sameInstanceRoot(root, releaseLedgerRoot())) return log('refused', 'board root mismatch');
  if (!p.senders.includes(mail.from) || (mail.intent ?? mail.kind) !== 'request') return log('refused', 'sender or intent');
  if (refs.some(r => r.startsWith(p.undo + ':')) && (!undo || refs.includes('needs-contract') || refs.some(r => /^(version|cell):/u.test(r))))
    return log('refused', 'ambiguous undo');
  if (undo) {
    const prior = rows().find(r => r.kind === 'undo' && r.receipt === undo);
    if (!prior) return log('refused', 'unknown or ambiguous undo');
    ({ version, cell } = prior);
  }
  if (!version || !cell || (!undo && !refs.includes('needs-contract'))) return log('refused', 'missing board coordinate');
  try {
    const policy = loadFleetConductorPolicy();
    const admission = (item: ChecklistItem) => admitBoardCells([item], new Set(), policy, now.getTime());
    let draft: GoalContract | undefined;
    board.mutate(version, board.releasedVersion(), devVersion(), data => {
      const item = data.items.find(x => x.id === cell);
      if (!item || (!undo && item.status !== 'yellow')) throw Error('not a yellow cell');
      const history = rows();
      const before = item.contract;
      if (undo) {
        const prior = history.find(r => r.kind === 'undo' && r.receipt === undo);
        const last = data.history.slice().reverse().find(e => e.id === cell && ['contract', 'move', 'remove', 'add'].includes(e.field));
        if (!prior?.draft || last?.field !== 'contract' || last.reason !== receipt || last.by !== address || !isDeepStrictEqual(before, prior.draft))
          throw Error('stale undo');
        delete item.contract;
      } else {
        if (sensitive(item, refs)) throw Error('security4');
        if (before || !admission(item).contractless) throw Error('not needs-contract');
        if (history.some(r => r.kind === 'undo' && r.msg === mail.id)) throw Error('duplicate prescription');
        const since = now.getTime() - 3_600_000; // not-policy: hour in ms
        const used = history.filter(r => r.kind === 'undo' && Date.parse(r.at) > since);
        if (used.length >= p.per_hour_max) throw Error('hourly cap');
        // The external-goal template assumes clearance. Board mail follows the
        // registration door and preserves uncertainty for post-land review.
        const own = { edge: one('edge:'), event: one('event:') };
        if (!own.edge.trim() || !own.event.trim())
          throw Error(`no edge and event of its own; ${mail.from} sends the request again with refs edge:<the case at its edge> and event:<what shows it on the shipped path>`);
        const template = elanGoalContract(cell, item.doneCriterion || item.title, own);
        draft = { ...template, goal: cell, core: template.core.map(row => ({
          ...row, security4: refs.includes('security4:none') ? 'none' : 'unknown',
        })) };
        cellDoor({ ...item, contract: draft, existingCard: true }, 'set');
        log('undo', p.undo, draft);
        item.contract = draft;
      }
      item.updatedBy = address;
      item.updatedAt = at;
      data.history.push({ id: cell, field: 'contract', from: before ?? null, to: item.contract ?? null,
        by: address, at, reason: undo ? 'undo:' + receipt : receipt, released: data.released, dev: data.dev });
      return true;
    }, stored => {
      const item = stored.items.find(x => x.id === cell);
      if (!item || !isDeepStrictEqual(item.contract, draft) || (!undo && (item.status !== 'yellow' || !cellContractOf(item) || !admission(item).eligible.length)))
        throw Error('verify failed');
    });
  } catch (error) {
    return log(undo ? 'refused' : 'needs-contract', error instanceof Error ? error.message : String(error));
  }
  return log(undo ? 'reverted' : 'act', p.verify);
}
