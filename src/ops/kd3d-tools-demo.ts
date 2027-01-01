// demo-3D-TOOLS-DEMO — Customer C 1-4 single-prop 3D tools comparison & Blender headless inspection runner.
import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export const TOOL_IDS = ['meshy', 'rodin', 'realityscan', 'blender', 'booth-studio'] as const;
export type ToolId = (typeof TOOL_IDS)[number];

export const REQUIRED_RENDER_ANGLES = ['front', 'quarter', 'top'] as const;
export type RenderAngle = (typeof REQUIRED_RENDER_ANGLES)[number];

export interface ToolComparisonEntry {
  readonly id: ToolId;
  readonly displayName: string;
  readonly role: string;
  readonly accountPolicy: string;
  readonly paidPlanUsed: false;
  readonly license: string;
  readonly costSummary: string;
  readonly typicalTime: string;
  readonly qualitySummary: string;
  readonly outputFormats: readonly string[];
}

export const TOOL_COMPARISON_ROWS: readonly ToolComparisonEntry[] = [
  {
    id: 'meshy',
    displayName: 'Meshy',
    role: 'Image-to-3D draft (web)',
    accountPolicy: 'crown-free-tier',
    paidPlanUsed: false,
    license: 'Meshy Free Tier terms (proposal draft only)',
    costSummary: 'Free tier ($0; no paid plan without approval)',
    typicalTime: '1-3 min',
    qualitySummary: 'Medium-high visual texture for quick concept drafts',
    outputFormats: ['glb', 'fbx', 'obj'],
  },
  {
    id: 'rodin',
    displayName: 'Hyper3D Rodin',
    role: 'Image-to-3D draft (web)',
    accountPolicy: 'crown-free-tier',
    paidPlanUsed: false,
    license: 'Hyper3D Free Tier terms (proposal draft only)',
    costSummary: 'Free tier ($0; no paid plan without approval)',
    typicalTime: '2-5 min',
    qualitySummary: 'Clean hard-surface geometry for booth furniture/props',
    outputFormats: ['glb', 'obj', 'fbx'],
  },
  {
    id: 'realityscan',
    displayName: 'RealityScan',
    role: 'Phone photogrammetry (real object)',
    accountPolicy: 'crown-phone-capture',
    paidPlanUsed: false,
    license: 'Epic RealityScan mobile free terms',
    costSummary: 'Free phone capture ($0)',
    typicalTime: '5-15 min',
    qualitySummary: 'Photorealistic surface texture from physical object capture',
    outputFormats: ['glb', 'fbx', 'obj'],
  },
  {
    id: 'blender',
    displayName: 'Blender',
    role: 'Headless GLB inspect, booth placement & 3-angle render',
    accountPolicy: 'local-oss',
    paidPlanUsed: false,
    license: 'GNU GPL',
    costSummary: '$0 (local open-source)',
    typicalTime: '<1 min',
    qualitySummary: 'Deterministic bbox/axes/textures check and accurate scene renders',
    outputFormats: ['glb', 'png', 'json'],
  },
  {
    id: 'booth-studio',
    displayName: 'Booth Studio (TripoSR)',
    role: 'Image-to-3D via TripoSR (local or RunPod)',
    accountPolicy: 'local-or-runpod',
    paidPlanUsed: false,
    license: 'MIT (TripoSR)',
    costSummary: '$0 local GPU / low on-demand RunPod GPU',
    typicalTime: '15-60 sec',
    qualitySummary: 'Fast automated massing & booth workflow integration',
    outputFormats: ['glb', 'obj'],
  },
];

export interface MeasuredDimensions {
  readonly widthM: number;
  readonly depthM: number;
  readonly heightM: number;
}

export interface GlbInspectionSummary {
  readonly glbPath: string;
  readonly byteLength: number;
  readonly bboxDims: { readonly x: number; readonly y: number; readonly z: number };
  readonly axes: { readonly forward: string; readonly up: string; readonly sourceUp: string };
  readonly textures: readonly string[];
}

export interface RenderArtifact {
  readonly angle: string;
  readonly path: string;
  readonly bytes: number;
}

export interface BlenderInspectionReport {
  readonly schema: 1;
  readonly glbPath: string;
  readonly bboxDims: { readonly x: number; readonly y: number; readonly z: number };
  readonly axes: { readonly forward: string; readonly up: string; readonly sourceUp: string };
  readonly textures: readonly string[];
  readonly boothPlacement: {
    readonly boothDimsM: { readonly width: number; readonly depth: number; readonly height: number };
    readonly requestedRealDimsM: MeasuredDimensions;
    readonly placedDimsM: MeasuredDimensions;
    readonly groundedAtZ: number;
  };
  readonly renders: readonly RenderArtifact[];
}

export interface PreparedToolArtifact {
  readonly tool: ToolId;
  readonly glbPath: string;
  readonly renders: readonly RenderArtifact[];
}

export interface DeliverableAuditResult {
  readonly ok: boolean;
  readonly errors: readonly string[];
  readonly toolsCovered: readonly ToolId[];
  readonly hasMinuteByMinuteScript: boolean;
  readonly hasRealMeasurementDisclaimer: boolean;
  readonly hasFallbackFlow: boolean;
  readonly hasComparisonAxes: boolean;
  readonly hasOutOfScopeNotice: boolean;
  readonly preparedToolsCount: number;
  readonly preparedArtifacts: readonly PreparedToolArtifact[];
}

export interface DemoRunInput {
  readonly universeRoot: string;
  readonly propId: string;
  readonly glbPath: string;
  readonly measuredDims: string;
  readonly renderOutDir: string;
  readonly preparedDir: string;
  readonly demoScriptPath: string;
  readonly comparisonTablePath: string;
  readonly blenderScriptPath: string;
  readonly requestedPaidPlanTools?: readonly ToolId[];
  readonly paidPlanApproved?: boolean;
  readonly extraPropIds?: readonly string[];
  readonly extraToolIds?: readonly string[];
}

export interface BlenderExecOutput {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export type BlenderExecFn = (args: readonly string[], cwd: string) => Promise<BlenderExecOutput>;

export interface DemoRunDeps {
  readonly execBlender?: BlenderExecFn;
}

export interface DemoRunResult {
  readonly status: 'passed' | 'fallback-ready' | 'failed';
  readonly passed: boolean;
  readonly livePassed: boolean;
  readonly demoProceedable: boolean;
  readonly fallbackActive: boolean;
  readonly propId: string;
  readonly measuredDims: MeasuredDimensions | null;
  readonly glbReadError: string | null;
  readonly renderWriteError: string | null;
  readonly errors: readonly string[];
  readonly deliverables: DeliverableAuditResult;
  readonly blenderReport: BlenderInspectionReport | null;
  readonly preparedFallback: readonly PreparedToolArtifact[];
  readonly blenderCommand: readonly string[];
}

const GLTF_MAGIC = 0x46546c67; // 'glTF'
const JSON_CHUNK_TYPE = 0x4e4f534a; // 'JSON'

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

/** Parses WxDxH dimensions in m, cm, or mm (default m). */
export function parseMeasuredDimensions(spec: string): MeasuredDimensions {
  const match = /^\s*([0-9]+(?:\.[0-9]+)?)\s*[xX,]\s*([0-9]+(?:\.[0-9]+)?)\s*[xX,]\s*([0-9]+(?:\.[0-9]+)?)\s*(mm|cm|m)?\s*$/u.exec(
    spec,
  );
  if (!match) {
    throw new Error(`Invalid measured dimensions '${spec}': expected WxDxH (e.g. 0.8x0.5x1.0)`);
  }
  const unit = (match[4] ?? 'm').toLowerCase();
  const scale = unit === 'm' ? 1 : unit === 'cm' ? 0.01 : 0.001;
  const widthM = round6(Number(match[1]) * scale);
  const depthM = round6(Number(match[2]) * scale);
  const heightM = round6(Number(match[3]) * scale);
  if (!Number.isFinite(widthM) || !Number.isFinite(depthM) || !Number.isFinite(heightM) || widthM <= 0 || depthM <= 0 || heightM <= 0) {
    throw new Error(`Measured dimensions must be positive numbers: '${spec}'`);
  }
  return { widthM, depthM, heightM };
}

/** Inspects a binary GLB (glTF 2.0) file, extracting bbox dimensions, axis orientation, and texture names. */
export function inspectGlbFile(glbPath: string): GlbInspectionSummary {
  if (!existsSync(glbPath)) {
    throw new Error(`GLB read failed: file does not exist (${glbPath})`);
  }
  let raw: Buffer;
  try {
    raw = readFileSync(glbPath);
  } catch (error) {
    throw new Error(`GLB read failed: unable to read ${glbPath} (${error instanceof Error ? error.message : String(error)})`);
  }
  if (raw.length < 20) {
    throw new Error(`GLB read failed: file too short (${raw.length} bytes)`);
  }
  const magic = raw.readUInt32LE(0);
  const version = raw.readUInt32LE(4);
  const declaredLen = raw.readUInt32LE(8);
  if (magic !== GLTF_MAGIC || version !== 2 || declaredLen > raw.length) {
    throw new Error(`GLB read failed: invalid glTF 2.0 binary header in ${glbPath}`);
  }
  const chunkLen = raw.readUInt32LE(12);
  const chunkType = raw.readUInt32LE(16);
  if (chunkType !== JSON_CHUNK_TYPE || 20 + chunkLen > raw.length) {
    throw new Error(`GLB read failed: missing JSON chunk in ${glbPath}`);
  }
  let gltf: Record<string, unknown>;
  try {
    gltf = JSON.parse(raw.subarray(20, 20 + chunkLen).toString('utf8')) as Record<string, unknown>;
  } catch (error) {
    throw new Error(`GLB read failed: malformed glTF JSON (${error instanceof Error ? error.message : String(error)})`);
  }

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  const accessors = Array.isArray(gltf.accessors) ? (gltf.accessors as Array<Record<string, unknown>>) : [];
  const meshes = Array.isArray(gltf.meshes) ? (gltf.meshes as Array<Record<string, unknown>>) : [];
  const positionIndices = new Set<number>();
  for (const mesh of meshes) {
    const prims = Array.isArray(mesh.primitives) ? (mesh.primitives as Array<Record<string, unknown>>) : [];
    for (const prim of prims) {
      const attrs = (prim.attributes ?? {}) as Record<string, unknown>;
      if (typeof attrs.POSITION === 'number') positionIndices.add(attrs.POSITION);
    }
  }
  for (const idx of positionIndices) {
    const acc = accessors[idx];
    if (!acc || !Array.isArray(acc.min) || !Array.isArray(acc.max) || acc.min.length < 3 || acc.max.length < 3) continue;
    minX = Math.min(minX, Number(acc.min[0]));
    minY = Math.min(minY, Number(acc.min[1]));
    minZ = Math.min(minZ, Number(acc.min[2]));
    maxX = Math.max(maxX, Number(acc.max[0]));
    maxY = Math.max(maxY, Number(acc.max[1]));
    maxZ = Math.max(maxZ, Number(acc.max[2]));
  }
  if (!Number.isFinite(minX) || !Number.isFinite(maxX)) {
    throw new Error(`GLB read failed: no mesh POSITION bounds found in ${glbPath}`);
  }

  const images = Array.isArray(gltf.images) ? (gltf.images as Array<Record<string, unknown>>) : [];
  const textures = images.map((img, i) =>
    typeof img.name === 'string' && img.name.trim() ? img.name.trim() : typeof img.uri === 'string' ? img.uri : `texture_${i}`,
  );

  return {
    glbPath,
    byteLength: raw.length,
    bboxDims: {
      x: round6(maxX - minX),
      y: round6(maxY - minY),
      z: round6(maxZ - minZ),
    },
    axes: {
      forward: '-Y',
      up: '+Z',
      sourceUp: '+Y',
    },
    textures,
  };
}

/** Collects prepared per-tool GLB + 3-angle render artifacts inside preparedDir. */
export function collectPreparedArtifacts(preparedDir: string): {
  readonly artifacts: PreparedToolArtifact[];
  readonly errors: string[];
} {
  const artifacts: PreparedToolArtifact[] = [];
  const errors: string[] = [];

  for (const tool of TOOL_IDS) {
    const toolDir = join(preparedDir, tool);
    const glbPath = join(toolDir, 'prop.glb');
    if (!existsSync(glbPath)) {
      errors.push(`Prepared GLB missing for tool '${tool}': ${glbPath}`);
      continue;
    }
    try {
      inspectGlbFile(glbPath);
    } catch (error) {
      errors.push(`Prepared GLB invalid for tool '${tool}': ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }

    const renders: RenderArtifact[] = [];
    let renderMissing = false;
    for (const angle of REQUIRED_RENDER_ANGLES) {
      const renderPath = join(toolDir, `render-${angle}.png`);
      if (!existsSync(renderPath)) {
        errors.push(`Prepared render missing for tool '${tool}' angle '${angle}': ${renderPath}`);
        renderMissing = true;
        continue;
      }
      const size = statSync(renderPath).size;
      if (size <= 0) {
        errors.push(`Prepared render is empty for tool '${tool}' angle '${angle}': ${renderPath}`);
        renderMissing = true;
        continue;
      }
      renders.push({ angle, path: renderPath, bytes: size });
    }
    if (!renderMissing) {
      artifacts.push({ tool, glbPath, renders });
    }
  }

  return { artifacts, errors };
}

/** Audits the Korean demo script, comparison table, and prepared artifacts against cell requirements. */
export function auditDeliverables(input: {
  readonly demoScriptPath: string;
  readonly comparisonTablePath: string;
  readonly preparedDir: string;
  readonly propId: string;
}): DeliverableAuditResult {
  const errors: string[] = [];
  let scriptText = '';
  let tableText = '';

  if (!existsSync(input.demoScriptPath)) {
    errors.push(`Korean demo script missing: ${input.demoScriptPath}`);
  } else {
    scriptText = readFileSync(input.demoScriptPath, 'utf8');
  }

  if (!existsSync(input.comparisonTablePath)) {
    errors.push(`Comparison table missing: ${input.comparisonTablePath}`);
  } else {
    tableText = readFileSync(input.comparisonTablePath, 'utf8');
  }

  const combined = `${scriptText}\n${tableText}`.toLowerCase();
  const toolMatchers: Readonly<Record<ToolId, RegExp>> = {
    meshy: /meshy/,
    rodin: /rodin/,
    realityscan: /realityscan/,
    blender: /blender/,
    'booth-studio': /booth studio.*triposr|triposr/,
  };

  const toolsCovered = TOOL_IDS.filter((tool) => toolMatchers[tool].test(combined));
  for (const tool of TOOL_IDS) {
    if (!toolsCovered.includes(tool)) {
      errors.push(`Deliverables missing coverage for tool '${tool}'`);
    }
  }

  const hasMinuteByMinuteScript = /\d{2}:\d{2}\s*~\s*\d{2}:\d{2}/.test(scriptText) && /강점|장점/.test(scriptText) && /약점|단점/.test(scriptText) && /라이선스/.test(scriptText);
  if (!hasMinuteByMinuteScript) {
    errors.push('Korean demo script must include minute-by-minute schedule, strengths/weaknesses, and licensing');
  }

  const hasRealMeasurementDisclaimer =
    /제안용 초안/.test(scriptText) &&
    /제작 치수/.test(scriptText) &&
    /실측/.test(scriptText) &&
    /proposal drafts only/i.test(tableText) &&
    /real measurement/i.test(tableText);
  if (!hasRealMeasurementDisclaimer) {
    errors.push('Deliverables must explicitly state proposal drafts only and real measurement requirement');
  }

  const hasFallbackFlow = /prepared/i.test(scriptText) && /실패/.test(scriptText) && /전환|대체/.test(scriptText);
  if (!hasFallbackFlow) {
    errors.push('Korean demo script must describe prepared-result fallback flow on live failure');
  }

  const hasComparisonAxes =
    /quality/i.test(tableText) &&
    /time/i.test(tableText) &&
    /cost/i.test(tableText) &&
    /output format/i.test(tableText);
  if (!hasComparisonAxes) {
    errors.push('Comparison table must include Quality, Time, Cost, and Output Format columns');
  }

  const hasOutOfScopeNotice = /out of scope/i.test(tableText) && /제외/.test(scriptText);
  if (!hasOutOfScopeNotice) {
    errors.push('Deliverables must state that additional props and tools remain out of scope');
  }

  const prepared = collectPreparedArtifacts(input.preparedDir);
  errors.push(...prepared.errors);

  if (!input.propId.trim()) {
    errors.push('A single propId is required');
  }

  return {
    ok: errors.length === 0,
    errors,
    toolsCovered,
    hasMinuteByMinuteScript,
    hasRealMeasurementDisclaimer,
    hasFallbackFlow,
    hasComparisonAxes,
    hasOutOfScopeNotice,
    preparedToolsCount: prepared.artifacts.length,
    preparedArtifacts: prepared.artifacts,
  };
}

const defaultExecBlender: BlenderExecFn = async (args, cwd) => {
  const proc = spawnSync('blender', [...args], { cwd, encoding: 'utf8' });
  const stderr = proc.error ? proc.error.message : proc.stderr ?? '';
  return {
    exitCode: proc.status ?? 1,
    stdout: proc.stdout ?? '',
    stderr,
  };
};

function checkDirectoryWritable(targetDir: string): string | null {
  let probe = resolve(targetDir);
  while (!existsSync(probe)) {
    const parent = dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  try {
    accessSync(probe, constants.W_OK);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

function parseBlenderReport(stdout: string, renderOutDir: string): BlenderInspectionReport | null {
  const marker = '[BLENDER-DEMO-REPORT]';
  for (const line of stdout.split('\n')) {
    const idx = line.indexOf(marker);
    if (idx !== -1) {
      const jsonText = line.slice(idx + marker.length).trim();
      try {
        return JSON.parse(jsonText) as BlenderInspectionReport;
      } catch {
        // Fall through to file check
      }
    }
  }
  const reportFile = join(renderOutDir, 'blender-report.json');
  if (existsSync(reportFile)) {
    try {
      return JSON.parse(readFileSync(reportFile, 'utf8')) as BlenderInspectionReport;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Runs the demo-3D-TOOLS-DEMO workflow:
 *  - Enforces single-prop scope & free/phone account policy (no unapproved paid plans)
 *  - Audits Korean script, comparison table, and prepared per-tool fallback artifacts
 *  - Inspects GLB and runs Blender headless script (`blender -b --python ... -- <glb> <dims>`)
 *  - On GLB-read failure: visibly reports error and triggers prepared-result fallback
 *  - On render-write failure: visibly reports error and never marks pass
 */
export async function runKd3dToolsDemo(input: DemoRunInput, deps: DemoRunDeps = {}): Promise<DemoRunResult> {
  const errors: string[] = [];
  const deliverables = auditDeliverables({
    demoScriptPath: input.demoScriptPath,
    comparisonTablePath: input.comparisonTablePath,
    preparedDir: input.preparedDir,
    propId: input.propId,
  });

  if ((input.extraPropIds?.length ?? 0) > 0 || (input.extraToolIds?.length ?? 0) > 0) {
    errors.push('Out of scope: additional props and additional tools are deferred and disallowed in this demo');
  }

  if ((input.requestedPaidPlanTools?.length ?? 0) > 0 && !input.paidPlanApproved) {
    errors.push(
      `Paid plan blocked without explicit approval for tools: ${input.requestedPaidPlanTools!.join(', ')}`,
    );
  }

  let parsedDims: MeasuredDimensions | null = null;
  try {
    parsedDims = parseMeasuredDimensions(input.measuredDims);
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  }

  const blenderArgs = [
    '-b',
    '--python',
    input.blenderScriptPath,
    '--',
    input.glbPath,
    input.measuredDims,
    '--out-dir',
    input.renderOutDir,
  ];

  // Policy/scope/dimensions failures cannot pass
  if (errors.length > 0 || !parsedDims) {
    return {
      status: 'failed',
      passed: false,
      livePassed: false,
      demoProceedable: false,
      fallbackActive: false,
      propId: input.propId,
      measuredDims: parsedDims,
      glbReadError: null,
      renderWriteError: null,
      errors: [...errors, ...deliverables.errors],
      deliverables,
      blenderReport: null,
      preparedFallback: [],
      blenderCommand: ['blender', ...blenderArgs],
    };
  }

  // Step 1: Check GLB readability first (or via Blender execution)
  let glbReadError: string | null = null;
  try {
    inspectGlbFile(input.glbPath);
  } catch (error) {
    glbReadError = error instanceof Error ? error.message : String(error);
  }

  if (glbReadError) {
    const allErrors = [glbReadError, ...deliverables.errors];
    const fallbackReady = deliverables.ok && deliverables.preparedArtifacts.length === TOOL_IDS.length;
    return {
      status: fallbackReady ? 'fallback-ready' : 'failed',
      passed: false,
      livePassed: false,
      demoProceedable: fallbackReady,
      fallbackActive: true,
      propId: input.propId,
      measuredDims: parsedDims,
      glbReadError,
      renderWriteError: null,
      errors: allErrors,
      deliverables,
      blenderReport: null,
      preparedFallback: deliverables.preparedArtifacts,
      blenderCommand: ['blender', ...blenderArgs],
    };
  }

  // Step 2: Check render output writability before/around Blender execution
  const writeCheckErr = checkDirectoryWritable(input.renderOutDir);
  const execBlender = deps.execBlender ?? defaultExecBlender;
  const execResult = await execBlender(blenderArgs, input.universeRoot);

  const combinedOutput = `${execResult.stdout}\n${execResult.stderr}`;
  if (execResult.exitCode !== 0) {
    if (/glb-read failed|import_scene\.gltf/i.test(combinedOutput)) {
      const msg = `GLB read failed during Blender execution: ${combinedOutput.trim() || `exit ${execResult.exitCode}`}`;
      const fallbackReady = deliverables.ok && deliverables.preparedArtifacts.length === TOOL_IDS.length;
      return {
        status: fallbackReady ? 'fallback-ready' : 'failed',
        passed: false,
        livePassed: false,
        demoProceedable: fallbackReady,
        fallbackActive: true,
        propId: input.propId,
        measuredDims: parsedDims,
        glbReadError: msg,
        renderWriteError: null,
        errors: [msg, ...deliverables.errors],
        deliverables,
        blenderReport: null,
        preparedFallback: deliverables.preparedArtifacts,
        blenderCommand: ['blender', ...blenderArgs],
      };
    }

    const renderErr =
      writeCheckErr !== null
        ? `Render write failed: output directory not writable (${writeCheckErr}); blender exit ${execResult.exitCode}`
        : `Render write failed: blender exited with ${execResult.exitCode}: ${combinedOutput.trim()}`;
    return {
      status: 'failed',
      passed: false,
      livePassed: false,
      demoProceedable: false,
      fallbackActive: false,
      propId: input.propId,
      measuredDims: parsedDims,
      glbReadError: null,
      renderWriteError: renderErr,
      errors: [renderErr, ...deliverables.errors],
      deliverables,
      blenderReport: null,
      preparedFallback: [],
      blenderCommand: ['blender', ...blenderArgs],
    };
  }

  const report = parseBlenderReport(execResult.stdout, input.renderOutDir);
  if (!report) {
    const renderErr = 'Render write failed: Blender did not produce a valid inspection/render report';
    return {
      status: 'failed',
      passed: false,
      livePassed: false,
      demoProceedable: false,
      fallbackActive: false,
      propId: input.propId,
      measuredDims: parsedDims,
      glbReadError: null,
      renderWriteError: renderErr,
      errors: [renderErr, ...deliverables.errors],
      deliverables,
      blenderReport: null,
      preparedFallback: [],
      blenderCommand: ['blender', ...blenderArgs],
    };
  }

  // Verify all 3 render outputs exist and are non-empty on disk
  const missingRenders: string[] = [];
  for (const angle of REQUIRED_RENDER_ANGLES) {
    const entry = report.renders.find((r) => r.angle === angle);
    if (!entry || !existsSync(entry.path) || statSync(entry.path).size <= 0) {
      missingRenders.push(angle);
    }
  }
  if (missingRenders.length > 0 || report.renders.length < REQUIRED_RENDER_ANGLES.length) {
    const renderErr = `Render write failed: missing or empty render outputs for angles [${missingRenders.join(', ')}]`;
    return {
      status: 'failed',
      passed: false,
      livePassed: false,
      demoProceedable: false,
      fallbackActive: false,
      propId: input.propId,
      measuredDims: parsedDims,
      glbReadError: null,
      renderWriteError: renderErr,
      errors: [renderErr, ...deliverables.errors],
      deliverables,
      blenderReport: report,
      preparedFallback: [],
      blenderCommand: ['blender', ...blenderArgs],
    };
  }

  if (!deliverables.ok) {
    return {
      status: 'failed',
      passed: false,
      livePassed: false,
      demoProceedable: false,
      fallbackActive: false,
      propId: input.propId,
      measuredDims: parsedDims,
      glbReadError: null,
      renderWriteError: null,
      errors: deliverables.errors,
      deliverables,
      blenderReport: report,
      preparedFallback: [],
      blenderCommand: ['blender', ...blenderArgs],
    };
  }

  return {
    status: 'passed',
    passed: true,
    livePassed: true,
    demoProceedable: true,
    fallbackActive: false,
    propId: input.propId,
    measuredDims: parsedDims,
    glbReadError: null,
    renderWriteError: null,
    errors: [],
    deliverables,
    blenderReport: report,
    preparedFallback: deliverables.preparedArtifacts,
    blenderCommand: ['blender', ...blenderArgs],
  };
}
