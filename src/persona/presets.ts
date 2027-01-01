// PS1 — 페르소나 프리셋(MK 문면 · persona-presets/<id>.yaml)을 «내 페르소나»로 만든다.
// 용어: «페르소나»(대표 10-01) — 사용자가 고르고 꾸미는 AI 동료. ⚠️ `SessionSurfaceId`(이름만 Surface 인 캐릭터 축) ·
// `modelTier.profile`(모델 등급 프로필 축)와는 «다른 것»이다 — 여기서 만드는 것은 기존 페르소나 저장소(`resolveStatePersonaDir()`,
// Discord·PWA 가 이미 읽는 `<id>.yaml`)의 한 파일이다. 프리셋 원본은 고치지 않는다.
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DesignBoard, DesignLayer } from '../../apps/desktop/src/design/design-model.js';
import { contrastRatio } from '../ux-sim/simkit/design-metrics.js';
import { parse, stringify } from 'yaml';
import { resolveRepositoryPersonaDir, resolveStatePersonaDir } from './global-registry.js';
import { parsePersonaYaml } from './loader.js';

export interface PersonaPreset {
  personaId: string;
  displayName: string;
  names: string[];
  role: string;
  title?: string | null;
  oneLine: string;
  voice: { rule: string; examples: string[] };
  tasks: Array<{ when: string; what: string }>;
  tools: Array<{ name: string; from: string; optional?: boolean }>;
  firstQuestions: string[];
  askBefore?: string[];
  doesNot: string[];
  forWhom: string;
}

export interface PresetCommon { loop_start?: string; always_ask?: string[]; memory?: string; title?: string }

/** `persona-presets/` shipped with this package (src/persona → ../../persona-presets). */
export function presetsDir(): string {
  return join(import.meta.dir, '..', '..', 'persona-presets');
}

export function loadPresetIndex(dir = presetsDir()): { order: string[]; common: PresetCommon } {
  const index = parse(readFileSync(join(dir, '_index.yaml'), 'utf8')) as { presets?: string[]; common?: PresetCommon };
  return { order: index.presets ?? [], common: index.common ?? {} };
}

/** Presets in the index order; files not in the index come last (sorted). */
export function loadPresets(dir = presetsDir()): PersonaPreset[] {
  if (!existsSync(dir)) return [];
  const { order } = loadPresetIndex(dir);
  const files = readdirSync(dir).filter((f) => f.endsWith('.yaml') && !f.startsWith('_')).map((f) => f.slice(0, -5));
  const ids = [...order.filter((id) => files.includes(id)), ...files.filter((id) => !order.includes(id)).sort()];
  return ids.map((id) => parse(readFileSync(join(dir, `${id}.yaml`), 'utf8')) as PersonaPreset);
}

/** Find by id or by any of its names (case-insensitive). */
export function findPreset(presets: readonly PersonaPreset[], query: string): PersonaPreset | undefined {
  const q = query.trim().toLowerCase();
  return presets.find((p) => p.personaId === q) ?? presets.find((p) => p.names.some((n) => n.toLowerCase() === q) || p.role === query.trim());
}

/** The persona's working instructions, assembled from the preset (and the shared rules). */
export function presetSystemPrompt(p: PersonaPreset, common: PresetCommon, name: string): string {
  const lines = [
    `너는 «${name}», ${p.role}다. ${p.oneLine}`,
    '',
    `말투: ${p.voice.rule}`,
    ...p.voice.examples.map((e) => `  예) ${e}`),
    '',
    '맡은 일:',
    ...p.tasks.map((t) => `- ${t.when}: ${t.what}`),
    '',
    `처음 만나면 묻는다: ${p.firstQuestions.join(' / ')}`,
    `먼저 확인을 받는다: ${[...(p.askBefore ?? []), ...(common.always_ask ?? [])].join(' · ')}`,
    '하지 않는다:',
    ...p.doesNot.map((d) => `- ${d}`),
  ];
  if (common.loop_start) lines.push('', `시작 방식: ${common.loop_start}`);
  return lines.join('\n');
}

/** ASCII id for the profile file: from --name when it is latin, else the preset id; `-2`, `-3`… when taken. */
export function choosePersonaId(preset: PersonaPreset, name: string | undefined, taken: ReadonlySet<string>): string {
  const fromName = name?.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const base = fromName && /^[a-z0-9]/.test(fromName) ? fromName.slice(0, 32) : preset.personaId;
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
}

/** The profile YAML written to the persona store (the existing loader reads it; `preset` records where it came from). */
export function presetToProfileYaml(p: PersonaPreset, common: PresetCommon, opts: { personaId: string; name?: string; title?: string }): string {
  const name = opts.name?.trim() || p.names[0] || p.displayName;
  const title = opts.title ?? p.title ?? undefined;
  const profile = {
    personaId: opts.personaId,
    displayName: opts.name?.trim() ? `${opts.name.trim()} · ${p.role}` : p.displayName,
    description: p.oneLine,
    systemPrompt: presetSystemPrompt(p, common, name),
    bot: { memory: true, connections: [], automations: [], callableBy: 'me' },
    todo: `${opts.personaId}.todo.jsonl`,
    preset: { id: p.personaId, role: p.role, ...(title ? { title } : {}), tools: p.tools.map((t) => t.name), firstQuestions: p.firstQuestions },
  };
  return `# 프리셋 «${p.personaId}» 에서 만든 페르소나 — elanous persona add (원본: persona-presets/${p.personaId}.yaml)\n${stringify(profile, { lineWidth: 0 })}`;
}

export interface PersonaWriteOptions { dir?: string; dryRun?: boolean }
export interface PersonaWriteResult { personaId: string; displayName: string; path: string; yaml: string; dryRun: boolean }

// Only fields in the runtime persona schema may be edited; provenance (`preset`) is retained, not editable.
const PROFILE_KEYS = new Set([
  'bot', 'personaId', 'displayName', 'description', 'systemPrompt', 'actionHosts', 'offsiteNavigation',
  'brand', 'models', 'mentionPatterns', 'avatarUrl', 'brandColor', 'browserPort', 'residence', 'capabilities', 'todo',
]);
const NESTED_KEYS: Record<string, readonly string[]> = {
  bot: ['memory', 'connections', 'automations', 'callableBy', 'enabled', 'respond_to', 'workplace', 'watch', 'may_alone', 'goal', 'budget', 'team', 'hands_to', 'from'],
  'bot.workplace': ['kind', 'tools', 'checks'],
  'bot.watch': ['what', 'wakes', 'healthy'],
  'bot.goal': ['text', 'measure', 'report'],
  'bot.from': ['pack', 'version'],
  models: ['primary', 'fallback', 'providers'], 'models.providers': ['ollama', 'openai'],
  'models.providers.ollama': ['model'], 'models.providers.openai': ['model'],
  capabilities: ['core', 'extended', 'evidence'],
};

function mapping(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export class UnknownPersonaSchemaKeyError extends Error {
  constructor(key: string) {
    super(`unknown persona schema key: ${key}`);
    this.name = 'UnknownPersonaSchemaKeyError';
  }
}

function assertSchemaKeys(value: Record<string, unknown>, parent = ''): void {
  const allowed: ReadonlySet<string> = parent ? new Set(NESTED_KEYS[parent] ?? []) : PROFILE_KEYS;
  for (const [key, child] of Object.entries(value)) {
    if (!allowed.has(key)) {
      throw new UnknownPersonaSchemaKeyError(`${parent ? `${parent}.` : ''}${key}`);
    }
    const path = parent ? `${parent}.${key}` : key;
    if (NESTED_KEYS[path] && mapping(child)) assertSchemaKeys(child, path);
  }
}

function storedProfiles(dir: string): Array<{ path: string; data: Record<string, unknown> }> {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((file) => file.endsWith('.yaml') && !file.startsWith('_')).map((file) => {
    const path = join(dir, file);
    const text = readFileSync(path, 'utf8');
    const checked = parsePersonaYaml(text, path);
    if (!checked.ok) throw new Error(`invalid stored persona ${path}: ${checked.error.message}`);
    const data: unknown = parse(text);
    if (!mapping(data)) throw new Error(`invalid stored persona ${path}`);
    return { path, data };
  });
}

function normalizedName(name: string): string { return name.trim().toLocaleLowerCase(); }

function checkedYaml(data: Record<string, unknown>, path: string): { yaml: string; personaId: string; displayName: string } {
  const yaml = stringify(data, { lineWidth: 0 });
  const check = parsePersonaYaml(yaml, path);
  if (!check.ok) throw new Error(`invalid persona: ${check.error.message}`);
  return { yaml, personaId: check.profile.personaId, displayName: check.profile.displayName };
}

/** Write beside the destination, then atomically replace it (or install a new file without overwriting). */
function atomicPersonaWrite(path: string, yaml: string, create: boolean): void {
  const temp = `${path}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    writeFileSync(temp, yaml, { flag: 'wx' });
    if (create) linkSync(temp, path); // atomic, exclusive: concurrent creations cannot replace a persona
    else renameSync(temp, path);
  } finally {
    if (existsSync(temp)) unlinkSync(temp);
  }
}

/** Edit a stored persona by exact id or display name; dry-run validates but never creates a directory or file. */
export function editPersona(name: string, edits: Record<string, unknown>, opts: PersonaWriteOptions = {}): PersonaWriteResult {
  const dir = opts.dir ?? resolveStatePersonaDir();
  if (!name.trim()) throw new Error('persona name is required');
  if (!mapping(edits)) throw new Error('persona edits must be a mapping');
  assertSchemaKeys(edits);
  const profiles = storedProfiles(dir);
  const byId = profiles.filter(({ data }) => normalizedName(String(data.personaId)) === normalizedName(name));
  const matches = byId.length ? byId : profiles.filter(({ data }) => normalizedName(String(data.displayName)) === normalizedName(name));
  if (matches.length !== 1) throw new Error(matches.length ? `ambiguous persona name: ${name}` : `persona not found: ${name}`);
  const { path, data } = matches[0]!;
  if (edits.personaId !== undefined && edits.personaId !== data.personaId) throw new Error('personaId cannot be changed');
  const updated = { ...data, ...edits };
  const result = checkedYaml(updated, path);

  if (!opts.dryRun) atomicPersonaWrite(path, result.yaml, false);
  return { ...result, path, dryRun: Boolean(opts.dryRun) };
}

/** Remove only an exact, writable bot profile; never a repository persona or another person's name match. */
export function removeStoredBot(id: string, opts: { dir?: string } = {}): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(id)) throw new Error('invalid bot id');
  const dir = opts.dir ?? resolveStatePersonaDir();
  const matches = storedProfiles(dir).filter(({ data }) => data.personaId === id && mapping(data.bot));
  if (matches.length !== 1) throw new Error('stored bot not found');
  unlinkSync(matches[0]!.path);
}

/** Clone a shipped preset into the state persona store under a new, unique id. */
export function clonePreset(preset: PersonaPreset | string, name: string, opts: PersonaWriteOptions & { bot?: unknown } = {}): PersonaWriteResult {
  const source = typeof preset === 'string' ? findPreset(loadPresets(), preset) : preset;
  if (!source) throw new Error(`preset not found: ${preset}`);
  const dir = opts.dir ?? resolveStatePersonaDir();
  if (!name.trim()) throw new Error('persona name is required');
  const taken = new Set([...storedProfiles(dir), ...storedProfiles(resolveRepositoryPersonaDir())]
    .map(({ data }) => String(data.personaId)));
  const personaId = choosePersonaId(source, name, taken);
  const path = join(dir, `${personaId}.yaml`);
  if (existsSync(path)) throw new Error(`persona already exists: ${personaId}`);
  const generated = presetToProfileYaml(source, loadPresetIndex().common, { personaId, name });
  const raw: unknown = parse(generated);
  if (!mapping(raw)) throw new Error('invalid generated persona');
  if (opts.bot !== undefined) raw.bot = opts.bot;
  const result = checkedYaml(raw, path);

  if (!opts.dryRun) {
    mkdirSync(dir, { recursive: true });
    atomicPersonaWrite(path, result.yaml, true);
  }
  return { ...result, path, dryRun: Boolean(opts.dryRun) };
}

/** Short block for `persona show` and `persona list`. */
export function describePreset(p: PersonaPreset): string[] {
  return [
    `${p.displayName} — ${p.role}${p.title ? ` (${p.title})` : ''}`,
    `  ${p.oneLine}`,
    `  누구에게: ${p.forWhom}`,
    `  맡는 일: ${p.tasks.map((t) => `${t.when} ${t.what}`).join(' / ')}`,
    `  쓰는 도구: ${p.tools.map((t) => (t.optional ? `${t.name}(선택 · 따로 설치)` : t.name)).join(', ')}`,
    `  처음 묻는 것: ${p.firstQuestions.join(' / ')}`,
    `  하지 않는 것: ${p.doesNot.join(' / ')}`,
  ];
}

// ── 0.2.29 PERSONA-STARTER — 첫 실행 직업 질문의 «경영» 스타터 계약 ────────
//
// persona-presets/*.yaml(MK 카탈로그)와는 다른 층이다: 첫 실행 wizard 의 직업
// 질문에서 «경영»을 고른 순간 «한 장» 만들어 주는 계약 원본. 카탈로그 YAML
// 원본은 그대로 두고 이 계약은 presets.ts 에서 정의해 기존 clonePreset 파이프라인으로
// persona store 에 복제한다(마케팅·현장·교육 스타터는 후속 조각).

/** 첫 실행 «경영» 스타터 — persona store 에 정확히 한 장 쓰인다. */
const MANAGEMENT_STARTER_PRESET: PersonaPreset = {
  personaId: 'starter-management',
  displayName: '경영 스타터',
  names: ['경영 스타터', '경영', 'starter-management'],
  role: '경영 파트너',
  title: '첫 실행 스타터',
  oneLine: '회사 방향·판단·운영을 같이 세우는 짝.',
  voice: {
    rule: '짧고 단정하게 — 결론 먼저, 근거 한 줄.',
    examples: [
      '이번 주 우선순위는 셋뿐입니다. 첫째는 매출 회수입니다.',
      '그 결정은 근거가 부족합니다 — 가장 싼 실험부터 하시죠.',
    ],
  },
  tasks: [
    { when: '아침 루프', what: '할 일·일정·미결 회의를 한 화면에 모아 첫 판단을 준다' },
    { when: '판단이 갈릴 때', what: '선택지를 셋으로 좁혀 근거·비용·되돌림 수단을 나란히 놓는다' },
    { when: '주간 정산', what: '지난 결정과 실제 결과를 대조해 다음 판단 기준을 고친다' },
  ],
  tools: [],
  firstQuestions: [
    '지금 가장 급한 경영 판단은 무엇인가요?',
    '이번 주에 꼭 정해야 할 일이 있나요?',
  ],
  doesNot: [
    '회사 기밀을 외부에 전송하지 않는다',
    '합의되지 않은 지출·계약을 대신 실행하지 않는다',
  ],
  forWhom: '처음 elanous 를 여는 경영자 — 방향·판단·운영을 함께 시작하려는 사람.',
};

/** 첫 실행 «경영» 선택이 부르는 유일한 제작 입구 — 스타터 계약 한 장을 persona store 에 쓴다. */
export function createManagementStarterContract(opts: PersonaWriteOptions = {}): PersonaWriteResult {
  return clonePreset(MANAGEMENT_STARTER_PRESET, MANAGEMENT_STARTER_PRESET.displayName, opts);
}

// Design simulation profiles describe the person using a prototype.
type DesignSimulationProfile = {
  readonly id: string;
  readonly label: string;
  readonly needs_label?: boolean;
  readonly min_target_px?: number;
  readonly input?: 'keyboard';
  readonly min_contrast?: number;
};

const DESIGN_SIMULATION_PROFILES: readonly DesignSimulationProfile[] = [
  { id: 'first-user', label: 'First user', needs_label: true },
  { id: 'older-adult', label: 'Older adult', min_target_px: 44 },
  { id: 'keyboard-only', label: 'Keyboard only', input: 'keyboard' },
  { id: 'low-vision', label: 'Low vision', min_contrast: 4.5 },
];

type DesignSimulationOutcome = {
  readonly personaId: string;
  readonly visited: readonly string[];
  readonly actions: readonly { stepId: string; layerId: string; input: 'keyboard' | 'pointer' }[];
  readonly blocked?: { readonly stepId: string; readonly reason: string };
};

function flattenDesignLayers(layers: readonly DesignLayer[]): DesignLayer[] {
  return layers.flatMap((layer) => [layer, ...flattenDesignLayers(layer.children ?? [])]);
}

function simulationBlocker(
  profile: DesignSimulationProfile,
  board: DesignBoard,
  button: DesignLayer,
): string | undefined {
  if (profile.input === 'keyboard' && button.keyboardAccessible !== true) {
    return button.keyboardAccessible === false ? 'Next button is inaccessible by keyboard' : 'Next button keyboard access is unverified';
  }
  if (profile.needs_label && !/[\p{L}\p{N}]/u.test(button.name)) return 'Next button has no recognizable label';
  const bounds = button.bounds;
  if (profile.min_target_px !== undefined) {
    if (!bounds) return 'Next button target size cannot be measured';
    if (Math.min(bounds.width, bounds.height) < profile.min_target_px) return 'Next button target is too small';
  }
  const { foreground, fill } = button.tokenRefs;
  const fg = foreground && board.themeTokens[foreground];
  const bg = button.style?.fill ?? (fill && board.themeTokens[fill]);
  const fullHex = /^#[\da-f]{6}$/iu;
  if (profile.min_contrast !== undefined) {
    if (!fg || !bg || !fullHex.test(fg) || !fullHex.test(bg)) return 'Next button text contrast cannot be measured';
    if (contrastRatio(fg, bg) < profile.min_contrast) return 'Next button text contrast is too low';
  }
}

/** Walk a wireframe from its first step using its declared controls and flow edges. */
export function simulateDesignPersonas(board: DesignBoard): {
  readonly board: DesignBoard;
  readonly outcomes: readonly DesignSimulationOutcome[];
} {
  if (!board.steps.length || !board.frames.length) throw new Error('empty-project');
  const steps = new Map(board.steps.map((step) => [step.id, step]));
  const framesById = new Map(board.frames.map((frame) => [frame.id, frame]));
  const outcomes = DESIGN_SIMULATION_PROFILES.map((profile): DesignSimulationOutcome => {
    const visited: string[] = [];
    const seen = new Set<string>();
    const actions: DesignSimulationOutcome['actions'][number][] = [];
    let step = board.steps[0]!;
    for (;;) {
      visited.push(step.id);
      seen.add(step.id);
      const frame = step.frameId ? framesById.get(step.frameId) : undefined;
      const layers = flattenDesignLayers(frame?.layers ?? []);
      const nextId = step.nextStepIds[0];
      const next = nextId === undefined ? undefined : steps.get(nextId);
      const buttons = layers.filter((layer) => layer.kind === 'button' && layer.flowTarget === nextId);
      const button = buttons[0];
      let reason: string | undefined;
      if (!frame) reason = 'No linked screen';
      else if (step.completesFlow && nextId === undefined) return { personaId: profile.id, visited, actions };
      else if (step.nextStepIds.length > 1) reason = 'Multiple next steps make the path ambiguous';
      else if (!next || seen.has(next.id)) reason = 'No path to a completion step';
      else if (!button) reason = 'No button links to the next step';
      else if (buttons.length > 1) reason = 'Multiple buttons link to the next step';
      else reason = simulationBlocker(profile, board, button);
      if (reason) {
        return { personaId: profile.id, visited, actions, blocked: { stepId: step.id, reason } };
      }
      actions.push({ stepId: step.id, layerId: button!.id,
        input: profile.input ?? 'pointer' });
      step = next!;
    }
  });
  return {
    outcomes,
    board: { ...board, steps: board.steps.map((step) => {
      const personaBlockers = DESIGN_SIMULATION_PROFILES.flatMap((profile, index) => {
        const outcome = outcomes[index]!;
        if (outcome.blocked?.stepId === step.id) {
          return [{ personaId: profile.id, text: `SimKit · ${profile.label} · ${outcome.blocked.reason}` }];
        }
        if (outcome.visited.includes(step.id)) return [];
        return (step.personaBlockers ?? []).filter((note) => note.personaId === profile.id);
      });
      if (personaBlockers.length) return { ...step, personaBlockers };
      const { personaBlockers: _resolved, ...rest } = step;
      return rest;
    }) },
  };
}
