import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { parse, parseDocument, LineCounter } from 'yaml';
import { runtimeRoot } from '../../instance/cli-bin.js';
import { isPerSystemText } from './per-system.js';
import type { CheckIssue, CheckResult, PlaybookAction, PlaybookStep, TestPlaybook, RunRow, RunState } from './types.js';

export const ACTIONS = new Set<PlaybookAction>(['app.open', 'app.close', 'type', 'press', 'menu', 'click', 'wait', 'look', 'shot']);
export const ID = /^[a-z][a-z0-9-]*$/;
export const RUN_ID = /^\d{14}-[0-9a-f]{8}$/;
export const KNOWN_MACHINE_KINDS = new Set(['mac', 'windows', 'linux']);
const secretKey = /secret|password|token|credential|api[_-]?key/i;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const nonempty = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
const lineOf = (source: string, needle: string) => { const index = source.indexOf(needle); return index < 0 ? 1 : source.slice(0, index).split('\n').length; };
function walkSecrets(value: unknown, path = ''): string | null { if (record(value)) for (const [key, child] of Object.entries(value)) { if (secretKey.test(key) || (record(child) && Object.hasOwn(child, 'secret'))) return `${path ? `${path}.` : ''}${key}`; const found = walkSecrets(child, path ? `${path}.${key}` : key); if (found) return found; } if (Array.isArray(value)) for (let index = 0; index < value.length; index++) { const found = walkSecrets(value[index], `${path}[${index}]`); if (found) return found; } return null; }
function issue(source: string, message: string, needle?: string): CheckIssue { return { line: needle ? lineOf(source, needle) : 1, message }; }

export function checkPlaybookSource(source: string, file = '<playbook>'): CheckResult {
  const issues: CheckIssue[] = []; let parsed: unknown;
  try { parsed = parse(source); } catch (error) { const text = error instanceof Error ? error.message : String(error); const line = Number(/line (\d+)/i.exec(text)?.[1] ?? 1); return { ok: false, issues: [{ line, message: `${file}: ${text}` }], source }; }
  if (!record(parsed)) return { ok: false, issues: [issue(source, 'playbook must be a mapping')], source };
  const p = parsed;
  const known = new Set(['schema', 'kind', 'id', 'title', 'why', 'area', 'machines', 'needs', 'inputs', 'steps', 'always']);
  for (const key of Object.keys(p)) if (!known.has(key)) issues.push(issue(source, `unknown playbook key: ${key}`, key));
  if (p.schema !== 'recipe@1') issues.push(issue(source, 'schema must be recipe@1', 'schema'));
  if (p.kind !== 'test') issues.push(issue(source, 'kind must be test', 'kind'));
  for (const field of ['id', 'why', 'area'] as const) if (!nonempty(p[field])) issues.push(issue(source, `${field} is required`, field));
  if (nonempty(p.id) && !ID.test(p.id)) issues.push(issue(source, 'id must be kebab-case', String(p.id)));
  if (!record(p.title) || !nonempty(p.title.en) || !nonempty(p.title.ko)) issues.push(issue(source, 'title.en and title.ko are required', 'title'));
  if (!Array.isArray(p.machines) || p.machines.length === 0 || !p.machines.every(nonempty)) issues.push(issue(source, 'machines must be a non-empty list', 'machines'));
  else for (const machine of p.machines as string[]) if (!KNOWN_MACHINE_KINDS.has(machine)) issues.push(issue(source, `unknown machine: ${machine}`, machine));
  if (!Array.isArray(p.steps) || p.steps.length === 0) issues.push(issue(source, 'steps must be a non-empty list', 'steps'));
  const seen = new Set<string>();
  const lines = new LineCounter(); const document = parseDocument(source, { lineCounter: lines });
  if (Array.isArray(p.steps)) for (const [stepIndex, raw] of p.steps.entries()) {
    if (!record(raw)) { issues.push(issue(source, 'each step must be a mapping', 'steps')); continue; }
    const step = raw; const id = String(step.id ?? '');
    if (!nonempty(step.id) || !ID.test(id) || seen.has(id)) issues.push(issue(source, `step id is missing or duplicated: ${id || '<empty>'}`, id || 'steps')); seen.add(id);
    if (!nonempty(step.do)) issues.push(issue(source, `step ${id || '<empty>'} is missing do`, id || 'steps')); else if (!ACTIONS.has(step.do as PlaybookAction)) issues.push(issue(source, `unknown action: ${step.do}`, String(step.do)));
    if (step.do === 'type' && !record(step.target)) issues.push(issue(source, `step ${id} type requires target`, id));
    if (step.do === 'click' && !record(step.target)) issues.push(issue(source, `step ${id} click requires target`, id));
    if (step.do === 'type' && !nonempty(step.text)) issues.push(issue(source, `step ${id} type requires text`, id));
    if (step.do === 'press' && !(nonempty(step.keys) || (Array.isArray(step.keys) && step.keys.length > 0 && step.keys.every(nonempty)) || isPerSystemText(step.keys))) issues.push(issue(source, `step ${id} press requires keys`, id));
    if (step.do === 'press' && Array.isArray(p.machines) && p.machines.includes('mac') && p.machines.includes('windows')) {
      const keys = typeof step.keys === 'string' ? [step.keys] : Array.isArray(step.keys) ? step.keys : [];
      const index = keys.findIndex(key => typeof key === 'string' && /(^|\+)\s*(Cmd|Command|Meta|Ctrl|Control|Option|Win|Windows|Super)\s*(\+|$)/i.test(key));
      if (index >= 0) {
        const match = /(^|\+)\s*(Cmd|Command|Meta|Ctrl|Control|Option|Win|Windows|Super)\s*(\+|$)/i.exec(keys[index] as string)!;
        const nodePath: (string | number)[] = ['steps', stepIndex, 'keys'];
        if (Array.isArray(step.keys)) nodePath.push(index);
        const node = document.getIn(nodePath, true) as { range?: [number, number, number] } | undefined;
        const message = /^(Cmd|Command|Meta)$/i.test(match[2]!) ? `step ${id} uses Cmd on both systems; use Mod instead` : `step ${id} uses ${match[2]} on both systems; use an explicit mac/windows pair instead`;
        issues.push({ line: node?.range ? lines.linePos(node.range[0]).line : lineOf(source, id), message });
      }
    }
    if (step.do === 'menu' && !nonempty(step.menu)) issues.push(issue(source, `step ${id} menu requires menu id`, id));
    if (step.do === 'wait' && !record(step.expect)) issues.push(issue(source, `step ${id} wait requires expect`, id));
    if (step.do === 'look' && !record(step.expect)) issues.push(issue(source, `step ${id} look requires expect`, id));
    if (step.shot !== undefined && typeof step.shot !== 'boolean') issues.push(issue(source, `step ${id} shot must be boolean`, id));
    if (!record(step.expect)) issues.push(issue(source, `step ${id} must declare expect`, id));
    const allowed: Record<string, Set<string>> = { 'app.open': new Set(['id', 'do', 'expect', 'within_s', 'shot']), 'app.close': new Set(['id', 'do', 'expect', 'within_s', 'shot']), type: new Set(['id', 'do', 'target', 'text', 'expect', 'within_s', 'shot']), press: new Set(['id', 'do', 'keys', 'expect', 'within_s', 'shot']), menu: new Set(['id', 'do', 'menu', 'expect', 'within_s', 'shot']), click: new Set(['id', 'do', 'target', 'expect', 'within_s', 'shot']), wait: new Set(['id', 'do', 'expect', 'within_s', 'shot']), look: new Set(['id', 'do', 'target', 'expect', 'within_s', 'shot']), shot: new Set(['id', 'do', 'target', 'expect', 'within_s']) };
    if (allowed[String(step.do)]) for (const key of Object.keys(step)) if (!allowed[String(step.do)]!.has(key)) issues.push(issue(source, `unknown key ${key} on step ${id}`, key));
    if (record(step.expect) && step.expect.text !== undefined && !(nonempty(step.expect.text) || isPerSystemText(step.expect.text))) issues.push(issue(source, `step ${id} expect.text must be text or a complete mac/windows pair`, id));
    if (record(step.expect) && record(step.expect.visible) && record(step.expect.visible.text) && !isPerSystemText(step.expect.visible.text)) issues.push(issue(source, `step ${id} expect.visible.text must have both mac and windows`, id));
    if (record(step.expect)) { const expect = step.expect; const expectKeys = new Set(['visible', 'contains', 'text', 'not_empty', 'before']); for (const key of Object.keys(expect)) if (!expectKeys.has(key)) issues.push(issue(source, `unknown expect key ${key} on step ${id}`, key)); if (expect.visible !== undefined && !record(expect.visible)) issues.push(issue(source, `step ${id} expect.visible must be a mapping`, 'visible')); if (expect.contains !== undefined && !(nonempty(expect.contains) || isPerSystemText(expect.contains))) issues.push(issue(source, `step ${id} expect.contains must be text`, 'contains')); if (expect.not_empty !== undefined && typeof expect.not_empty !== 'boolean') issues.push(issue(source, `step ${id} expect.not_empty must be boolean`, 'not_empty')); if (expect.before !== undefined && (!record(expect.before) || Object.keys(expect.before).some(key => key !== 'absent' || !record((expect.before as Record<string, unknown>)[key])))) issues.push(issue(source, `step ${id} expect.before only supports absent`, 'before')); }
  }
  if (p.always !== undefined && (!Array.isArray(p.always) || (p.always as unknown[]).some(item => !record(item) || item.do !== 'app.close'))) issues.push(issue(source, 'always may only contain app.close', 'always'));
  const secret = walkSecrets(parsed); if (secret) issues.push(issue(source, `secret value refused at ${secret}`, secret));
  return issues.length ? { ok: false, issues, source } : { ok: true, playbook: parsed as unknown as TestPlaybook, issues, source };
}
export function checkPlaybookFile(file: string): CheckResult { return checkPlaybookSource(readFileSync(file, 'utf8'), file); }
export function discoverPlaybooks(root = runtimeRoot()): string[] { const dir = resolve(root, 'graphs/test-playbooks'); return existsSync(dir) ? readdirSync(dir).filter(name => name.endsWith('.yaml')).map(name => join(dir, name)).sort() : []; }
export function loadPlaybooks(root = runtimeRoot()): TestPlaybook[] { return discoverPlaybooks(root).map(file => { const result = checkPlaybookFile(file); if (!result.ok) throw new Error(result.issues.map(i => `${file}:${i.line}: ${i.message}`).join('\n')); return result.playbook!; }); }
export function loadPlaybook(id: string, root = runtimeRoot()): { playbook: TestPlaybook; source: string; file: string } { const file = discoverPlaybooks(root).find(candidate => basename(candidate, '.yaml') === id); if (!file) throw new Error(`unknown playbook: ${id}`); const source = readFileSync(file, 'utf8'); const result = checkPlaybookSource(source, file); if (!result.ok) throw new Error(result.issues.map(i => `${file}:${i.line}: ${i.message}`).join('\n')); return { playbook: result.playbook!, source, file }; }
export function safeRunId() { return `${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${randomUUID().slice(0, 8)}`; }
export function sha(source: string) { return createHash('sha256').update(source).digest('hex'); }
export function interpolate(value: unknown, inputs: Record<string, unknown>): unknown { if (typeof value === 'string') return value.replace(/\$\{([A-Za-z0-9_.-]+)\}/g, (_, key) => String(inputs[key] ?? '')); if (Array.isArray(value)) return value.map(item => interpolate(item, inputs)); if (record(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, interpolate(item, inputs)])); return value; }
export function writeJson(path: string, value: unknown) { writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`); }
export function validRunId(id: string): boolean { return RUN_ID.test(id); }
export function requireRunId(id: string): void { if (!validRunId(id)) throw new Error(`invalid run id: ${id}`); }
export function pruneRuns(root: string, _playbook: string, rows: RunRow[]) { const chronological = [...rows].sort((a, b) => a.started_at.localeCompare(b.started_at)); const keep = new Set(chronological.slice(-50).map(row => row.id)); let previous: RunState | undefined; for (const row of chronological) { if (row.state === 'wrong' && previous === 'ok') keep.add(row.id); previous = row.state; } for (const row of rows) if (!keep.has(row.id)) rmSync(join(root, row.id), { recursive: true, force: true }); }
export { mkdirSync, readFileSync, existsSync };
