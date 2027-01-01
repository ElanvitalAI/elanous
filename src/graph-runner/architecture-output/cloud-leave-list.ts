import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export type LeaveDifficulty = 'easy' | 'middle' | 'hard';

export interface CloudExitEntry {
  readonly nodeId: string;
  readonly label: string;
  readonly service: string;
  readonly blockId: string | null;
  readonly exportHow: string;
  readonly difficulty: LeaveDifficulty;
  readonly leaveWhen: string;
}

export interface CloudExitSummary {
  readonly entries: readonly CloudExitEntry[];
  readonly hardParts: readonly string[];
  readonly hardPartWarning: string | null;
  readonly htmlWarning: string;
  readonly htmlSummary: string;
}

interface BuildingBlock {
  readonly id: string;
  readonly kind: string;
  readonly leave_when: string;
  readonly clouds?: Record<string, { readonly service?: string; readonly card?: string }>;
}

interface RuleMatch {
  readonly test: RegExp;
  readonly blockId: string;
  readonly guidanceId: string;
}

const DEFAULT_PACK_ROOT = resolve(import.meta.dir, '../../../packs/cloud-expansion');

const escaped = (input: string): string =>
  input.replace(/[&<>"']/gu, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);

const SERVICE_RULES: readonly RuleMatch[] = [
  { test: /\b(?:spanner|cloud\s+spanner|firestore|bigtable|dynamodb)\b/iu, blockId: 'database-server', guidanceId: 'database-server' },
  { test: /\b(?:cloud\s+iam|custom\s+iam)\b/iu, blockId: 'sign-in', guidanceId: 'sign-in' },
  { test: /\b(?:cloud\s+sql|postgresql|rds|aurora)\b/iu, blockId: 'database-server', guidanceId: 'database-server-vendor-specific' },
  { test: /\b(?:cloud\s+storage|s3)\b/iu, blockId: 'files', guidanceId: 'files' },
  { test: /\b(?:firebase\s+hosting|cloud\s+cdn)\b/iu, blockId: 'static-site', guidanceId: 'static-site' },
  { test: /\bcloud\s+run\s+worker\b/iu, blockId: 'worker', guidanceId: 'worker' },
  { test: /\b(?:cloud\s+scheduler|cloud\s+run\s+jobs)\b/iu, blockId: 'scheduled-job', guidanceId: 'scheduled-job' },
  { test: /\b(?:cloud\s+run|gke(?:\s+standard)?)\b/iu, blockId: 'service', guidanceId: 'service' },
  { test: /\b(?:cloud\s+tasks|pub\/?sub)\b/iu, blockId: 'queue', guidanceId: 'queue' },
  { test: /\b(?:memorystore|redis)\b/iu, blockId: 'cache', guidanceId: 'cache' },
  { test: /\bidentity\s+platform\b/iu, blockId: 'sign-in', guidanceId: 'sign-in-vendor-specific' },
  { test: /\bsecret\s+manager\b/iu, blockId: 'secrets', guidanceId: 'secrets' },
  { test: /\b(?:cloud\s+logging|cloud\s+monitoring)\b/iu, blockId: 'logs', guidanceId: 'logs' },
  { test: /\b(?:load\s+balancer|alb)\b/iu, blockId: 'address', guidanceId: 'address' },
  { test: /\bwebsocket/iu, blockId: 'realtime', guidanceId: 'realtime' },
];

function loadPackFacts(packRoot: string): { blocksById: Map<string, BuildingBlock>; guidance: Record<string, { difficulty: LeaveDifficulty; export_how: string }> } {
  const rawBlocks = JSON.parse(readFileSync(join(packRoot, 'references/building-blocks.json'), 'utf8')) as { blocks?: unknown };
  if (!rawBlocks || !Array.isArray(rawBlocks.blocks)) throw new Error('building-blocks.json missing blocks array');
  const blocksById = new Map<string, BuildingBlock>();
  for (const item of rawBlocks.blocks) {
    if (!item || typeof item !== 'object') throw new Error('invalid building-blocks entry');
    const block = item as BuildingBlock;
    if (typeof block.id !== 'string' || typeof block.leave_when !== 'string' || !block.leave_when.trim()) {
      throw new Error(`building-blocks entry ${String(block.id)} missing leave_when`);
    }
    blocksById.set(block.id, block);
  }
  const leaveCard = JSON.parse(readFileSync(join(packRoot, 'content/leave-again.json'), 'utf8')) as { id?: unknown; body?: unknown; exit_guidance?: Record<string, { difficulty: LeaveDifficulty; export_how: string }> };
  if (leaveCard.id !== 'leave-again' || typeof leaveCard.body !== 'string' || !leaveCard.body.trim()) {
    throw new Error('leave-again card missing or invalid');
  }
  if (!leaveCard.exit_guidance) throw new Error('leave-again card missing exit guidance');
  return { blocksById, guidance: leaveCard.exit_guidance };
}

function isCloudPartNode(layer: string, zone: string, service: string): boolean {
  if (layer === 'users') return false;
  if (zone === 'external' && !/\b(?:cloud|iam|cdn|load\s+balancer|firebase|spanner|firestore|s3|rds|dynamodb)\b/iu.test(service)) {
    return false;
  }
  if (layer === 'security' && !/\b(?:cloud\s+iam|custom\s+iam)\b/iu.test(service)) {
    return false;
  }
  if (layer === 'edge' && /^(?:https\s+ingress|ingress)$/iu.test(service.trim())) {
    return false;
  }
  return true;
}

export function buildCloudExitSummary(
  provider: string,
  nodes: ReadonlyArray<Record<string, unknown>>,
  packRoot = DEFAULT_PACK_ROOT,
): CloudExitSummary {
  if (!['gcp', 'aws'].includes(provider)) {
    return { entries: [], hardParts: [], hardPartWarning: null, htmlWarning: '', htmlSummary: '' };
  }
  const { blocksById, guidance } = loadPackFacts(packRoot);

  const entries: CloudExitEntry[] = [];
  for (const node of nodes) {
    const nodeId = typeof node.id === 'string' ? node.id.trim() : '';
    const label = typeof node.label === 'string' ? node.label.trim() : nodeId;
    const service = typeof node.service === 'string' ? node.service.trim() : '';
    const layer = typeof node.layer === 'string' ? node.layer.trim().toLowerCase() : '';
    const zone = typeof node.zone === 'string' ? node.zone.trim().toLowerCase() : '';
    if (!service || !isCloudPartNode(layer, zone, service)) continue;

    const matched = SERVICE_RULES.find(rule => rule.test.test(service));
    if (matched) {
      const block = blocksById.get(matched.blockId);
      if (!block) throw new Error(`building-blocks.json missing block ${matched.blockId}`);
      const fact = guidance[matched.guidanceId];
      if (!fact || !['easy', 'middle', 'hard'].includes(fact.difficulty) || typeof fact.export_how !== 'string' || !fact.export_how.trim()) {
        throw new Error(`leave-again card missing exit guidance ${matched.guidanceId}`);
      }
      entries.push({
        nodeId,
        label,
        service,
        blockId: block.id,
        exportHow: fact.export_how,
        difficulty: fact.difficulty,
        leaveWhen: block.leave_when,
      });
    } else {
      entries.push({
        nodeId,
        label,
        service,
        blockId: null,
        exportHow: 'Manual export required: unknown cloud service has no verified exit path',
        difficulty: 'hard',
        leaveWhen: 'Leave when a local replacement is verified',
      });
    }
  }

  if (entries.length === 0) {
    return { entries: [], hardParts: [], hardPartWarning: null, htmlWarning: '', htmlSummary: '' };
  }

  const hardEntries = entries.filter(entry => entry.difficulty === 'hard');
  const hardParts = hardEntries.map(entry => entry.service);
  const hardPartWarning = hardEntries.length > 0
    ? `Hard to leave before choosing: ${hardEntries.map(entry => `${entry.service} (${entry.exportHow})`).join('; ')}.`
    : null;

  const htmlWarning = hardPartWarning
    ? `<div class="hard-leave-warning" data-el="design.cloud.hard-leave-warning"><strong>Hard part disclosure before choice:</strong> ${escaped(hardPartWarning)}</div>`
    : '';

  const rows = entries.map(entry =>
    `<tr><td>${escaped(entry.label)}</td><td>${escaped(entry.service)}</td><td>${escaped(entry.difficulty)}</td><td>${escaped(entry.exportHow)}</td><td>${escaped(entry.leaveWhen)}</td></tr>`,
  ).join('');
  const htmlSummary = `<div class="cloud-leave-list" data-el="design.cloud.leave-list"><h2>Cloud exit summary (How to come back)</h2><p>Each cloud part lists how to export its data, its leaving difficulty (easy, middle, or hard), and when to leave it. No export is run and no account is touched.</p><table class="table"><thead><tr><th>Part</th><th>Cloud service</th><th>Difficulty</th><th>How to export data</th><th>Leave when</th></tr></thead><tbody>${rows}</tbody></table></div>`;

  return { entries, hardParts, hardPartWarning, htmlWarning, htmlSummary };
}
