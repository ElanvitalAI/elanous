#!/usr/bin/env bun
// ── si-walk-legality — H5 옛 엔진 실 런 걸음 → si-pipeline 간선 합법성 그림자 검사기 ──
//
// `graphs/units/si-pipeline/si-pipeline.yaml` 에 선언된 entry_node · terminal_nodes · edges
// 인접 행렬을 정본으로 삼아 실제 self-implement 런의 단계 전이 시퀀스를 검사한다.
// 불법 전이는 매일 보고용 1줄 형식(`ILLEGAL run=<id> transition=<from>-><to> ...`)으로 출력한다.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { graphDocument } from '../src/graph-v2/graph-document.js';

export interface SiPipelineGraphSpec {
  readonly graphId: string;
  readonly entryNode: string;
  readonly terminalNodes: ReadonlySet<string>;
  readonly declaredNodes: ReadonlySet<string>;
  readonly allowedTransitions: ReadonlyMap<string, ReadonlySet<string>>;
}

export interface IllegalWalkTransition {
  readonly runId: string;
  readonly stepIndex: number;
  readonly from: string;
  readonly to: string;
  readonly reason: 'invalid-entry' | 'undeclared-edge' | 'transition-after-terminal' | 'empty-walk';
}

export interface WalkLegalityResult {
  readonly runId: string;
  readonly legal: boolean;
  readonly stepCount: number;
  readonly illegalTransitions: readonly IllegalWalkTransition[];
}

export interface DailyLegalityReport {
  readonly generatedAt: string;
  readonly totalRuns: number;
  readonly legalRuns: number;
  readonly illegalRuns: number;
  readonly illegalTransitions: readonly IllegalWalkTransition[];
  readonly lines: readonly string[];
}

interface RawSiPipelineYaml {
  graph_id?: string;
  entry_node?: string;
  terminal_nodes?: string[];
  nodes?: Array<{ node_id?: string }>;
  edges?: Array<{ from?: string; to?: string; map?: Record<string, string> }>;
}

/** `graphs/units/si-pipeline/si-pipeline.yaml` 에서 합법 전이 인접 맵을 로드한다. */
export function loadSiPipelineAdjacency(yamlPath: string): SiPipelineGraphSpec {
  const raw = graphDocument(readFileSync(yamlPath, 'utf8'), yamlPath) as RawSiPipelineYaml;
  if (!raw || typeof raw !== 'object' || typeof raw.entry_node !== 'string' || !raw.entry_node) {
    throw new Error(`invalid si-pipeline yaml (missing entry_node): ${yamlPath}`);
  }

  const terminalNodes = new Set<string>(Array.isArray(raw.terminal_nodes) ? raw.terminal_nodes : []);
  const declaredNodes = new Set<string>();
  for (const node of raw.nodes ?? []) {
    if (typeof node.node_id === 'string' && node.node_id) declaredNodes.add(node.node_id);
  }
  for (const t of terminalNodes) declaredNodes.add(t);

  const allowedTransitions = new Map<string, Set<string>>();
  for (const edge of raw.edges ?? []) {
    if (typeof edge.from !== 'string' || !edge.from) continue;
    const targets = allowedTransitions.get(edge.from) ?? new Set<string>();
    if (typeof edge.to === 'string' && edge.to) {
      targets.add(edge.to);
    }
    if (edge.map && typeof edge.map === 'object') {
      for (const dest of Object.values(edge.map)) {
        if (typeof dest === 'string' && dest) targets.add(dest);
      }
    }
    allowedTransitions.set(edge.from, targets);
  }

  return {
    graphId: typeof raw.graph_id === 'string' ? raw.graph_id : 'si-pipeline',
    entryNode: raw.entry_node,
    terminalNodes,
    declaredNodes,
    allowedTransitions,
  };
}

/** 단일 런의 걸음 시퀀스(`steps`)가 `si-pipeline` 선언 간선 안에서 합법인지 판정한다. */
export function checkWalkLegality(
  runId: string,
  steps: readonly string[],
  pipeline: SiPipelineGraphSpec,
): WalkLegalityResult {
  const illegalTransitions: IllegalWalkTransition[] = [];

  if (steps.length === 0) {
    illegalTransitions.push({
      runId,
      stepIndex: 0,
      from: 'START',
      to: 'EMPTY',
      reason: 'empty-walk',
    });
    return { runId, legal: false, stepCount: 0, illegalTransitions };
  }

  if (steps[0] !== pipeline.entryNode) {
    illegalTransitions.push({
      runId,
      stepIndex: 0,
      from: 'START',
      to: steps[0],
      reason: 'invalid-entry',
    });
  }

  for (let idx = 0; idx < steps.length - 1; idx += 1) {
    const from = steps[idx];
    const to = steps[idx + 1];
    if (pipeline.terminalNodes.has(from)) {
      illegalTransitions.push({
        runId,
        stepIndex: idx + 1,
        from,
        to,
        reason: 'transition-after-terminal',
      });
      continue;
    }
    const allowed = pipeline.allowedTransitions.get(from);
    if (!allowed || !allowed.has(to)) {
      illegalTransitions.push({
        runId,
        stepIndex: idx + 1,
        from,
        to,
        reason: 'undeclared-edge',
      });
    }
  }

  return {
    runId,
    legal: illegalTransitions.length === 0,
    stepCount: steps.length,
    illegalTransitions,
  };
}

/** 런 레코드 JSON 에서 걸음 배열(`walk` | `path` | `stages` | `nodes[].nodeId`)을 추출한다. */
export function extractWalkStepsFromRunRecord(record: unknown): { runId: string; steps: string[] } | null {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return null;
  const obj = record as Record<string, unknown>;
  const runId = typeof obj.runId === 'string'
    ? obj.runId
    : typeof obj.id === 'string'
      ? obj.id
      : '';
  if (!runId) return null;

  for (const key of ['walk', 'path', 'stages'] as const) {
    const candidate = obj[key];
    if (Array.isArray(candidate) && candidate.every((item) => typeof item === 'string')) {
      return { runId, steps: candidate as string[] };
    }
  }

  if (Array.isArray(obj.nodes)) {
    const nodeIds = obj.nodes
      .map((entry) => (entry && typeof entry === 'object' ? (entry as Record<string, unknown>).nodeId : undefined))
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
    if (nodeIds.length > 0) return { runId, steps: nodeIds };
  }

  return null;
}

/** 일일 그림자 보고: 요약 1줄 + 불법 전이마다 `run=<id> transition=<from>-><to>` 1줄. */
export function buildDailyLegalityReport(
  results: readonly WalkLegalityResult[],
  now: () => Date = () => new Date(),
): DailyLegalityReport {
  const illegalTransitions = results.flatMap((r) => r.illegalTransitions);
  const legalRuns = results.filter((r) => r.legal).length;
  const illegalRuns = results.length - legalRuns;

  const lines: string[] = [
    `SI-WALK-LEGALITY shadow: total=${results.length} legal=${legalRuns} illegal=${illegalRuns} violations=${illegalTransitions.length}`,
    ...illegalTransitions.map(
      (item) =>
        `ILLEGAL run=${item.runId} transition=${item.from}->${item.to} step=${item.stepIndex} reason=${item.reason}`,
    ),
  ];

  return {
    generatedAt: now().toISOString(),
    totalRuns: results.length,
    legalRuns,
    illegalRuns,
    illegalTransitions,
    lines,
  };
}

/** 런 JSON 파일들이 모여 있는 디렉터리를 스캔해 그림자 합법성 보고를 생성한다. */
export function evaluateRunsDirectoryShadow(
  runsDir: string,
  pipeline: SiPipelineGraphSpec,
  now: () => Date = () => new Date(),
): DailyLegalityReport {
  const results: WalkLegalityResult[] = [];
  if (existsSync(runsDir)) {
    for (const file of readdirSync(runsDir).sort()) {
      if (!file.endsWith('.json')) continue;
      try {
        const parsed = JSON.parse(readFileSync(join(runsDir, file), 'utf8')) as unknown;
        const extracted = extractWalkStepsFromRunRecord(parsed);
        if (extracted) {
          results.push(checkWalkLegality(extracted.runId, extracted.steps, pipeline));
        }
      } catch {
        /* 파싱 불가 파일은 그림자 리포트에서 건너뛴다 */
      }
    }
  }
  return buildDailyLegalityReport(results, now);
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  let pipelinePath = resolve(import.meta.dir, '..', 'graphs', 'units', 'si-pipeline', 'si-pipeline.yaml');
  let runsDir = '';
  let asJson = false;

  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--pipeline' && args[i + 1]) {
      pipelinePath = resolve(args[i + 1]);
      i += 1;
    } else if (args[i] === '--runs-dir' && args[i + 1]) {
      runsDir = resolve(args[i + 1]);
      i += 1;
    } else if (args[i] === '--json') {
      asJson = true;
    }
  }

  const pipeline = loadSiPipelineAdjacency(pipelinePath);
  const report = evaluateRunsDirectoryShadow(runsDir, pipeline);
  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(report.lines.join('\n'));
  }
}
