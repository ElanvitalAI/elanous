// BROWSER-DEMO-FIGMA-GROWTH-PATH — one Figma frame link for the browser growth-path row.
// Policy is the only source of the file key, node id, and host. A missing or oversized row refuses the link.
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

export interface GrowthStage {
  id: string;
  label: string;
  when: string;
}

export interface GrowthPathPolicy {
  version: number;
  cell: string;
  row: string;
  title: string;
  fileKey: string;
  nodeId: string;
  host: string;
  minStages: number;
  maxStages: number;
  stages: GrowthStage[];
}

export interface GrowthPathFrame {
  ok: true;
  cell: string;
  row: string;
  title: string;
  frameUrl: string;
  nodeId: string;
  stageIds: string[];
}

export type GrowthPathResult =
  | GrowthPathFrame
  | { ok: false; reason: 'empty-row' | 'oversized-row' | 'bad-policy' };

const FILE_KEY = /^[A-Za-z0-9]{10,64}$/;
const NODE_ID = /^\d{1,6}-\d{1,6}$/;

export function loadGrowthPathPolicy(path: string): GrowthPathPolicy {
  const doc = parse(readFileSync(path, 'utf8')) as GrowthPathPolicy;
  if (!doc || doc.version !== 1 || !Array.isArray(doc.stages)) throw new Error('bad growth-path policy');
  return doc;
}

/** Assemble the single frame URL. Returns a refusal when the row cannot be one frame. */
export function browserGrowthPathFrame(policy: GrowthPathPolicy): GrowthPathResult {
  const stages = policy.stages ?? [];
  if (stages.length === 0 || stages.length < policy.minStages) return { ok: false, reason: 'empty-row' };
  if (stages.length > policy.maxStages) return { ok: false, reason: 'oversized-row' };
  if (!FILE_KEY.test(policy.fileKey) || !NODE_ID.test(policy.nodeId) || policy.host !== 'www.figma.com') {
    return { ok: false, reason: 'bad-policy' };
  }
  const ids = stages.map(stage => stage.id);
  if (new Set(ids).size !== ids.length || stages.some(stage => !stage.id || !stage.label || !stage.when)) {
    return { ok: false, reason: 'bad-policy' };
  }
  const frameUrl = `https://${policy.host}/design/${policy.fileKey}?node-id=${policy.nodeId}`;
  return {
    ok: true,
    cell: policy.cell,
    row: policy.row,
    title: policy.title,
    frameUrl,
    nodeId: policy.nodeId,
    stageIds: ids,
  };
}
