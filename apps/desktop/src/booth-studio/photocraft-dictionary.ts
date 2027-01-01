import pack from '../../../../graphs/policies/booth-studio-photo-editor.yaml';
import generated from './photocraft/commands.json';

type RecordValue = Record<string, unknown>;
const isRecord = (value: unknown): value is RecordValue => {
  if (typeof value !== 'object' || value === null) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};
const isText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';
const isTextList = (value: unknown): value is string[] => Array.isArray(value) && value.every(isText);
type RangeMode = 'clamp' | 'refuse';
type StatusStrings = { ready: string; notes: string; refused: string };

export function parsePhotoEditorPolicy(raw: unknown) {
  if (!isRecord(raw) || raw.version !== 1 || !isRecord(raw.dictionary) || !isRecord(raw.validation) || !isRecord(raw.status)) {
    throw new Error('Invalid Booth photo editor policy');
  }
  const { include, source } = raw.dictionary;
  if (!isTextList(include) || !include.length || new Set(include).size !== include.length) throw new Error('Invalid dictionary.include');
  const { out_of_range: rangeMode, omit_allowed: omit, all_or_none: grouped } = raw.validation;
  if (rangeMode !== 'clamp' && rangeMode !== 'refuse') throw new Error('Invalid validation.out_of_range');
  if (!isRecord(omit) || !isRecord(grouped)) throw new Error('Invalid photo editor parameter policy');
  const omitAllowed = new Map<string, string[]>();
  const allOrNone = new Map<string, string[][]>();
  for (const [id, names] of Object.entries(omit)) {
    if (!include.includes(id) || !isTextList(names)) throw new Error(`Invalid validation.omit_allowed for ${id}`);
    omitAllowed.set(id, names);
  }
  for (const [id, groups] of Object.entries(grouped)) {
    if (!include.includes(id) || !Array.isArray(groups) || !groups.every(isTextList)) throw new Error(`Invalid validation.all_or_none for ${id}`);
    allOrNone.set(id, groups);
  }
  const status = new Map<string, StatusStrings>();
  for (const locale of ['en', 'ko']) {
    const messages = raw.status[locale];
    if (!isRecord(messages) || !isText(messages.ready) || !isText(messages.notes) ||
        !isText(messages.refused) || !messages.refused.includes('{reason}')) {
      throw new Error(`Invalid photo plan status strings for ${locale}`);
    }
    status.set(locale, { ready: messages.ready, notes: messages.notes, refused: messages.refused });
  }
  return { include, source: readSource(source), rangeMode: rangeMode as RangeMode, omitAllowed, allOrNone, status };
}

const sourceFields = ['tool', 'version', 'commit', 'release_zip_sha256', 'full_dump_sha256', 'command'] as const;
type Source = Record<(typeof sourceFields)[number], string>;
function readSource(raw: unknown): Source {
  if (!isRecord(raw)) throw new Error('Missing PhotoCraft dictionary source');
  for (const field of sourceFields) {
    if (!isText(raw[field])) throw new Error(`Missing PhotoCraft dictionary source.${field}`);
  }
  for (const field of ['full_dump_sha256', 'release_zip_sha256'] as const) {
    if (!/^[a-f0-9]{64}$/.test(raw[field] as string)) throw new Error(`Invalid PhotoCraft dictionary source.${field}`);
  }
  return raw as Source;
}
const policy = parsePhotoEditorPolicy(pack);

type Command = RecordValue & { id: string; label: string; params: string };
type Dictionary = { source: Source; commands: Command[] };

export function loadDictionary(raw: unknown = generated): Dictionary {
  if (!isRecord(raw)) throw new Error('Invalid PhotoCraft dictionary');
  const source = readSource(raw.source);
  if (!Array.isArray(raw.commands)) throw new Error('Missing PhotoCraft dictionary commands');
  const seen = new Set<string>();
  for (const command of raw.commands) {
    if (!isRecord(command) || !isText(command.id) || !isText(command.label) || !isText(command.params)) {
      throw new Error('Invalid PhotoCraft dictionary command');
    }
    if (seen.has(command.id)) throw new Error(`Duplicate PhotoCraft command ${command.id}`);
    seen.add(command.id);
  }
  if (raw === generated && (sourceFields.some(field => source[field] !== policy.source[field]) ||
      seen.size !== policy.include.length || policy.include.some(id => !seen.has(id)))) {
    throw new Error('PhotoCraft dictionary differs from policy');
  }
  return { source, commands: raw.commands };
}

type ParamType = 'number' | 'enum' | 'bool' | 'string' | 'px' | 'array' | 'opaque';
type ParamValue = string | number | boolean;
export type ParamSpec = {
  name: string;
  type: ParamType;
  min?: number;
  max?: number;
  default?: ParamValue;
  values?: ParamValue[];
  tupleLength?: number;
  colorizeRange?: { min: number; max: number };
  optional: boolean;
};

const numeric = '[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)';
const numericRange = new RegExp(`^(${numeric})\\.\\.(${numeric})$`);
const numericLiteral = new RegExp(`^${numeric}$`);

function literal(value: string): ParamValue {
  if (numericLiteral.test(value)) return Number(value);
  if (value === 'true' || value === 'false') return value === 'true';
  return value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1) : value;
}

// Split the outer grammar while preserving commas and pipes inside selectors,
// tuple declarations and quoted literals. The text following the outer } is prose.
function declarations(text: string): string[] {
  if (!text.startsWith('{')) return [];
  const fields: string[] = [];
  const closing: string[] = [];
  const pairs: Record<string, string> = { '[': ']', '{': '}', '(': ')' };
  let field = '';
  let quoted = false;
  let escaped = false;
  for (const char of text.slice(1)) {
    if (quoted) {
      if (!closing.includes(')')) field += char;
      if (char === '"' && !escaped) quoted = false;
      escaped = char === '\\' && !escaped;
    } else if (char === '"' && !closing.includes(')')) {
      quoted = true;
      field += char;
    } else if (!closing.length && (char === ',' || char === '}')) {
      fields.push(field.trim());
      field = '';
      if (char === '}') break;
    } else {
      const inComment = closing.includes(')');
      if (!inComment && char !== '(') field += char;
      if (char === closing.at(-1)) closing.pop();
      else if (Object.hasOwn(pairs, char) && (!inComment || char === '(')) closing.push(pairs[char]!);
    }
  }
  return fields;
}

function paramType(syntax: string): Pick<ParamSpec, 'type' | 'min' | 'max' | 'values' | 'tupleLength'> {
  const range = numericRange.exec(syntax);
  if (range) return { type: 'number', min: Number(range[1]), max: Number(range[2]) };
  if (syntax === 'px') return { type: 'px' };
  if (['number', 'pt', 'ppi', '%'].includes(syntax)) return { type: 'number' };
  if (syntax === 'bool') return { type: 'bool' };
  if (['str', 'text'].includes(syntax)) return { type: 'string' };
  if (syntax === '[x,y]') return { type: 'array', tupleLength: 2 };
  if (syntax === '[x,y,w,h]') return { type: 'array', tupleLength: 4 };
  if (/^\[[^\]]*\]$/.test(syntax)) return { type: 'array' };
  const options = /^(?:"([\w#…|-]+)"|([\d|]+))$/.exec(syntax);
  if (options) {
    const values = options[1]?.split('|') ?? options[2]!.split('|').map(Number);
    return { type: 'enum', values };
  }
  return { type: 'opaque' };
}

export function parseParamSpec(params: string): ParamSpec[] {
  const colorizeRanges = /; colorize: ([^)]*)\)\s*$/.exec(params)?.[1];
  let characterKeys = false;
  return declarations(params.trim()).flatMap(field => {
    const characterPrefix = '…character keys:';
    if (field.startsWith(characterPrefix)) {
      characterKeys = true;
      field = field.slice(characterPrefix.length).trim();
    }
    const bareKey = characterKeys && /^"([^"]+)"$/.exec(field);
    if (bareKey) return [{ name: bareKey[1]!, type: 'opaque', optional: true }];
    const named = /^"([^"]+)"\s*:\s*(.+)$/.exec(field);
    if (!named) return [];
    const name = named[1]!;
    const declaration = named[2]!;
    const assignment = /^(.*?)=(.+)$/.exec(declaration);
    const syntax = (assignment?.[1] ?? declaration).trim();
    const spec: ParamSpec = { name, ...paramType(syntax.replace(/\?$/, '')), optional: syntax.endsWith('?') || Boolean(assignment) };
    const colorizeRange = colorizeRanges?.split(', ').find(range => range.startsWith(`${name} `));
    const bounds = colorizeRange && numericRange.exec(colorizeRange.slice(name.length + 1));
    if (bounds) spec.colorizeRange = { min: Number(bounds[1]), max: Number(bounds[2]) };
    if (assignment) {
      const value = literal(assignment[2]!.trim());
      // Defaults such as "active" refer to the editor's current state.
      if (spec.type !== 'opaque' && matchesType(value, spec)) spec.default = value;
    }
    return [spec];
  });
}

function matchesType(value: unknown, spec: ParamSpec): boolean {
  switch (spec.type) {
    case 'number':
    case 'px': return typeof value === 'number' && Number.isFinite(value);
    case 'enum': return spec.values!.some(option =>
      option === '#rrggbb' ? typeof value === 'string' && /^#[\da-f]{6}$/i.test(value) : value === option);
    case 'bool': return typeof value === 'boolean';
    case 'string': return typeof value === 'string';
    case 'array':
      return Array.isArray(value) && (spec.tupleLength === undefined ||
        (value.length === spec.tupleLength && [...value].every(item => typeof item === 'number' && Number.isFinite(item))));
    case 'opaque': return value !== undefined;
  }
}

type Step = { id: string; params: RecordValue };
type Refusal = { index: number; id: string; reason: string };
type Result = { ok: boolean; steps: Step[]; refusals: Refusal[]; notes: string[]; reason: string | null; status: string };

function finish(steps: Step[], refusals: Refusal[], notes: string[], locale: 'en' | 'ko'): Result {
  const messages = policy.status.get(locale) ?? policy.status.get('en')!;
  const reason = refusals[0]?.reason ?? null;
  return {
    ok: reason === null, steps, refusals, notes, reason,
    status: reason === null ? (notes.length ? messages.notes : messages.ready) : messages.refused.replace('{reason}', () => reason),
  };
}

function validateParams(id: string, input: RecordValue, specs: ParamSpec[], rangeMode: RangeMode) {
  const params = new Map<string, unknown>();
  const notes: string[] = [];
  for (const name of Object.keys(input)) {
    if (!specs.some(spec => spec.name === name)) return { reason: `unknown parameter ${name}` };
  }
  for (const group of policy.allOrNone.get(id) ?? []) {
    const provided = group.filter(name => Object.hasOwn(input, name));
    if (provided.length && provided.length !== group.length) return { reason: `provide all or none of: ${group.join(', ')}` };
  }
  for (const spec of specs) {
    const { name } = spec;
    const { min, max } = input.colorize === true && spec.colorizeRange ? spec.colorizeRange : spec;
    if (!Object.hasOwn(input, name)) {
      if (spec.default !== undefined) params.set(name, spec.default);
      else if (!spec.optional && !policy.omitAllowed.get(id)?.includes(name)) return { reason: `missing parameter ${name}` };
      continue;
    }
    let value = input[name];
    if (!matchesType(value, spec)) {
      const expected = spec.tupleLength === undefined ? spec.type : `an array of ${spec.tupleLength} finite numbers`;
      return { reason: `${name} must be ${spec.values ? `one of: ${spec.values.join(', ')}` : expected}` };
    }
    if (typeof value === 'number' && min !== undefined && max !== undefined && (value < min || value > max)) {
      if (rangeMode === 'refuse') return { reason: `${name} ${value} outside ${min}..${max}` };
      const clamped = Math.max(min, Math.min(max, value));
      notes.push(`${id}: ${name} ${value} clamped to ${clamped} (${min}..${max})`);
      value = clamped;
    }
    params.set(name, value);
  }
  return { params: Object.fromEntries(params), notes };
}

export function validatePlan(plan: unknown, dict: Dictionary, options: { outOfRange?: RangeMode; locale?: 'en' | 'ko' } = {}): Result {
  const { outOfRange = policy.rangeMode, locale = 'en' } = options;
  const steps: Step[] = [];
  const refusals: Refusal[] = [];
  const notes: string[] = [];
  if (!Array.isArray(plan) || !plan.length) {
    return finish(steps, [{ index: -1, id: '', reason: 'expected a non-empty plan array' }], notes, locale);
  }
  const commands = new Map(dict.commands.map(command => [command.id, command]));
  for (const [index, step] of plan.entries()) {
    if (!isRecord(step) || !isText(step.id)) {
      refusals.push({ index, id: '', reason: 'expected a step with a command id' });
      continue;
    }
    const { id } = step;
    const command = commands.get(id);
    if (!command) {
      refusals.push({ index, id, reason: `unknown command ${id}` });
      continue;
    }
    const input = Object.hasOwn(step, 'params') ? step.params : {};
    if (!isRecord(input)) {
      refusals.push({ index, id, reason: 'params must be an object' });
      continue;
    }
    const result = validateParams(id, input, parseParamSpec(command.params), outOfRange);
    if (result.reason !== undefined) refusals.push({ index, id, reason: result.reason });
    else {
      steps.push({ id, params: result.params });
      notes.push(...result.notes);
    }
  }
  return finish(steps, refusals, notes, locale);
}

export function describeForPrompt(dict: Dictionary): string {
  return dict.commands.map(({ id, label, params }) => `${id}\t${label}\t${params}`).join('\n');
}

export function handlePhotoPlanEvent(event: unknown): Result {
  const locale = isRecord(event) && event.locale === 'ko' ? 'ko' : 'en';
  if (!isRecord(event) || event.type !== 'booth.photo-plan.submitted' || typeof event.planJson !== 'string') {
    return finish([], [{ index: -1, id: '', reason: 'expected booth.photo-plan.submitted with planJson' }], [], locale);
  }
  let plan: unknown;
  try {
    plan = JSON.parse(event.planJson);
  } catch {
    return finish([], [{ index: -1, id: '', reason: 'invalid plan JSON' }], [], locale);
  }
  return validatePlan(plan, loadDictionary(), { locale });
}
