// ELS-UI-TEMPLATE-SUPERVISOR-EDIT (0.4.8 P2 · TC · 내부 문서 `ELS-UI-YAML` §6):
// Supervisor YAML editing for screen templates and composite components under `cap:L3` scope:
//   - Validation gate: schema + `els ui lint` (closed primitive & bind vocabulary, zero code/expr)
//     + 3-size simulated terminal render (`40x8`, `80x16`, `120x24`)
//   - Immutable versioned `@<rev>` revisions + atomic rollback to any prior revision
//   - Append-only JSONL audit ledger recording who · what · why · rollback on every attempt.
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

export const SUPERVISOR_TEMPLATE_CAP = 'cap:L3' as const;

export const VALIDATION_VIEWPORTS = [
  { name: 'narrow', w: 40, h: 8 },
  { name: 'medium', w: 80, h: 16 },
  { name: 'wide', w: 120, h: 24 },
] as const;

const ALLOWED_PRIMITIVES = new Set([
  'text', 'box', 'row', 'column', 'stack', 'table', 'list',
  'sparkline', 'bar', 'gauge', 'badge', 'button', 'input', 'canvas', 'log', 'slot',
]);
const ALLOWED_BIND_SCHEMES = new Set(['bus', 'ledger', 'run', 'kg', 'ind', 'hitl']);
const FORBIDDEN_EXPR_RE = /\{\{|\$\{|\b(?:eval|Function|require|import)\b/u;
const HEADER_RE = /^([a-z][a-z0-9-]*)@(\d+)$/u;

export interface TemplateViewportSnapshot {
  readonly name: 'narrow' | 'medium' | 'wide';
  readonly w: number;
  readonly h: number;
  readonly lines: readonly string[];
}

export interface TemplateValidationResult {
  readonly ok: boolean;
  readonly kind?: 'screen' | 'component';
  readonly name?: string;
  readonly declaredRev?: number;
  readonly errors: readonly string[];
  readonly snapshots: readonly TemplateViewportSnapshot[];
}

export interface TemplateLedgerEntry {
  readonly seq: number;
  readonly at: string;
  readonly action: 'seed' | 'publish' | 'rollback' | 'refused';
  readonly who: string;
  readonly templateId: string;
  readonly fromRev: number | null;
  readonly toRev: number | null;
  readonly reason: string;
  readonly digestSha256: string;
}

export interface SupervisorEditRequest {
  readonly supervisorId: string;
  readonly capability: string;
  readonly templateId: string;
  readonly proposedYaml: string;
  readonly reason: string;
  readonly at?: string;
}

export type SupervisorEditResult =
  | {
    readonly ok: true;
    readonly templateId: string;
    readonly activeRev: number;
    readonly versionedId: string;
    readonly snapshots: readonly TemplateViewportSnapshot[];
    readonly ledgerEntry: TemplateLedgerEntry;
  }
  | {
    readonly ok: false;
    readonly code: 'cap-refused' | 'validation-failed';
    readonly errors: readonly string[];
    readonly activeRev: number | null;
    readonly ledgerEntry: TemplateLedgerEntry;
  };

export type TemplateRollbackResult =
  | {
    readonly ok: true;
    readonly templateId: string;
    readonly activeRev: number;
    readonly yaml: string;
    readonly snapshots: readonly TemplateViewportSnapshot[];
    readonly ledgerEntry: TemplateLedgerEntry;
  }
  | {
    readonly ok: false;
    readonly reason: string;
  };

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function fitLine(text: string, width: number): string {
  if (text.length === width) return text;
  if (text.length < width) return text + ' '.repeat(width - text.length);
  return width <= 1 ? text.slice(0, width) : `${text.slice(0, width - 1)}…`;
}

function lintNodesAndCollectLines(nodes: readonly unknown[], errors: string[], renderedTokens: string[]): void {
  for (const raw of nodes) {
    if (!isRecord(raw)) {
      errors.push('template body item must be a mapping');
      continue;
    }
    const keys = Object.keys(raw).filter((k) => k !== 'when' && k !== 'map');
    if (keys.length === 0) continue;
    const typeKey = keys[0]!;
    if (!ALLOWED_PRIMITIVES.has(typeKey)) {
      errors.push(`els ui lint: unknown primitive "${typeKey}"`);
      continue;
    }
    const payload = raw[typeKey];
    const checkStrings = (v: unknown): void => {
      if (typeof v === 'string') {
        if (FORBIDDEN_EXPR_RE.test(v)) {
          errors.push(`els ui lint: forbidden expression in "${v}"`);
        }
      } else if (Array.isArray(v)) {
        v.forEach(checkStrings);
      } else if (isRecord(v)) {
        if (typeof v.bind === 'string') {
          const scheme = v.bind.split(':')[0] ?? '';
          if (!ALLOWED_BIND_SCHEMES.has(scheme)) {
            errors.push(`els ui lint: undeclared bind scheme "${scheme}" in "${v.bind}"`);
          }
        }
        Object.values(v).forEach(checkStrings);
      }
    };
    checkStrings(payload);

    if (Array.isArray(payload)) {
      renderedTokens.push(`[${typeKey}]`);
      lintNodesAndCollectLines(payload, errors, renderedTokens);
    } else if (isRecord(payload)) {
      const title = isRecord(payload.chrome) && typeof payload.chrome.title === 'string'
        ? payload.chrome.title
        : typeof payload.label === 'string'
          ? payload.label
          : typeof payload.value === 'string'
            ? payload.value
            : typeof payload.bind === 'string'
              ? payload.bind
              : '';
      renderedTokens.push(`[${typeKey}] ${title}`.trim());
      if (Array.isArray(payload.children)) {
        lintNodesAndCollectLines(payload.children, errors, renderedTokens);
      }
    } else {
      renderedTokens.push(`[${typeKey}] ${String(payload ?? '')}`.trim());
    }
  }
}

/** Validate a UI screen/composite YAML candidate: schema + `els ui lint` + 3-size simulated render. */
export function validateTemplateCandidate(yamlText: string): TemplateValidationResult {
  const errors: string[] = [];
  let raw: unknown;
  try {
    raw = parse(yamlText);
  } catch (err) {
    return { ok: false, errors: [`yaml parse error: ${err instanceof Error ? err.message : String(err)}`], snapshots: [] };
  }
  if (!isRecord(raw)) {
    return { ok: false, errors: ['schema: template root must be a YAML object'], snapshots: [] };
  }

  const headerStr = typeof raw.component === 'string'
    ? raw.component.trim()
    : typeof raw.screen === 'string'
      ? raw.screen.trim()
      : '';
  const kind: 'component' | 'screen' | undefined = typeof raw.component === 'string'
    ? 'component'
    : typeof raw.screen === 'string'
      ? 'screen'
      : undefined;
  const headerMatch = HEADER_RE.exec(headerStr);
  if (!kind || !headerMatch) {
    return { ok: false, errors: ['schema: expected component: <name>@<rev> or screen: <name>@<rev>'], snapshots: [] };
  }
  const name = headerMatch[1]!;
  const declaredRev = Number.parseInt(headerMatch[2]!, 10);

  const renderedTokens: string[] = [`${kind}:${name}@${declaredRev}`];
  if (kind === 'component') {
    if (!Array.isArray(raw.body) || raw.body.length === 0) {
      errors.push('schema: component requires non-empty body array');
    } else {
      lintNodesAndCollectLines(raw.body, errors, renderedTokens);
    }
  } else {
    if (!Array.isArray(raw.areas) || raw.areas.length === 0) {
      errors.push('schema: screen requires non-empty areas array');
    } else {
      for (const area of raw.areas) {
        if (!isRecord(area) || typeof area.use !== 'string') {
          errors.push('schema: screen area must specify use: <component>');
        } else {
          renderedTokens.push(`area:${area.use}`);
        }
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, kind, name, declaredRev, errors, snapshots: [] };
  }

  const snapshots: TemplateViewportSnapshot[] = VALIDATION_VIEWPORTS.map((vp) => {
    const innerW = vp.w - 2;
    const bodyH = vp.h - 2;
    const top = `┌ ${name}@${declaredRev} ${'─'.repeat(Math.max(0, innerW - name.length - String(declaredRev).length - 3))}┐`;
    const bottom = `└${'─'.repeat(innerW)}┘`;
    const body: string[] = [];
    for (let i = 0; i < bodyH; i += 1) {
      body.push(`│${fitLine(renderedTokens[i] ?? '', innerW)}│`);
    }
    return {
      name: vp.name,
      w: vp.w,
      h: vp.h,
      lines: [fitLine(top, vp.w), ...body, fitLine(bottom, vp.w)],
    };
  });

  return { ok: true, kind, name, declaredRev, errors: [], snapshots };
}

/** Persistent versioned store for supervisor UI template edits with cap:L3 gating, rollback, and audit ledger. */
export class UiTemplateRevisionStore {
  private readonly rootDir: string;
  private readonly templatesDir: string;
  private readonly ledgerPath: string;
  private readonly activeRevs = new Map<string, number>();
  private seq = 0;

  constructor(rootDir: string) {
    this.rootDir = rootDir;
    this.templatesDir = join(rootDir, 'templates');
    this.ledgerPath = join(rootDir, 'edit-ledger.jsonl');
    mkdirSync(this.templatesDir, { recursive: true });
  }

  private revFile(templateId: string, rev: number): string {
    return join(this.templatesDir, `${templateId}@${rev}.yaml`);
  }

  private appendLedger(entry: Omit<TemplateLedgerEntry, 'seq'>): TemplateLedgerEntry {
    const full: TemplateLedgerEntry = { seq: ++this.seq, ...entry };
    appendFileSync(this.ledgerPath, `${JSON.stringify(full)}\n`, 'utf8');
    return full;
  }

  /** Seed initial revision `@1` for a template. */
  seedInitial(templateId: string, yamlText: string, who = 'system', at = new Date().toISOString()): TemplateLedgerEntry {
    const check = validateTemplateCandidate(yamlText);
    if (!check.ok) throw new Error(`initial template invalid: ${check.errors.join('; ')}`);
    const rev = check.declaredRev ?? 1;
    writeFileSync(this.revFile(templateId, rev), yamlText, 'utf8');
    this.activeRevs.set(templateId, rev);
    return this.appendLedger({
      at,
      action: 'seed',
      who,
      templateId,
      fromRev: null,
      toRev: rev,
      reason: 'initial template seed',
      digestSha256: sha256(yamlText),
    });
  }

  getActiveRevision(templateId: string): { readonly rev: number; readonly yaml: string } | null {
    const rev = this.activeRevs.get(templateId);
    if (rev === undefined) return null;
    const p = this.revFile(templateId, rev);
    if (!existsSync(p)) return null;
    return { rev, yaml: readFileSync(p, 'utf8') };
  }

  readLedger(): readonly TemplateLedgerEntry[] {
    if (!existsSync(this.ledgerPath)) return [];
    return readFileSync(this.ledgerPath, 'utf8')
      .split('\n')
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as TemplateLedgerEntry);
  }

  /** Apply a supervisor YAML edit: enforce cap:L3, validate schema + lint + 3-size render, mint new @rev, log to ledger. */
  applySupervisorEdit(req: SupervisorEditRequest): SupervisorEditResult {
    const at = req.at ?? new Date().toISOString();
    const prevRev = this.activeRevs.get(req.templateId) ?? null;

    if (req.capability !== SUPERVISOR_TEMPLATE_CAP) {
      const ledgerEntry = this.appendLedger({
        at,
        action: 'refused',
        who: req.supervisorId,
        templateId: req.templateId,
        fromRev: prevRev,
        toRev: prevRev,
        reason: `cap-refused: requires ${SUPERVISOR_TEMPLATE_CAP} (got ${req.capability})`,
        digestSha256: sha256(req.proposedYaml),
      });
      return {
        ok: false,
        code: 'cap-refused',
        errors: [`requires ${SUPERVISOR_TEMPLATE_CAP} (got ${req.capability})`],
        activeRev: prevRev,
        ledgerEntry,
      };
    }

    const nextRev = (prevRev ?? 0) + 1;
    const versionedYaml = req.proposedYaml.replace(
      /^(\s*(?:component|screen):\s*[a-z][a-z0-9-]*)@\d+/m,
      `$1@${nextRev}`,
    );
    const check = validateTemplateCandidate(versionedYaml);
    if (!check.ok) {
      const ledgerEntry = this.appendLedger({
        at,
        action: 'refused',
        who: req.supervisorId,
        templateId: req.templateId,
        fromRev: prevRev,
        toRev: prevRev,
        reason: `validation-failed: ${check.errors.join('; ')}`,
        digestSha256: sha256(req.proposedYaml),
      });
      return {
        ok: false,
        code: 'validation-failed',
        errors: check.errors,
        activeRev: prevRev,
        ledgerEntry,
      };
    }

    writeFileSync(this.revFile(req.templateId, nextRev), versionedYaml, 'utf8');
    this.activeRevs.set(req.templateId, nextRev);
    const ledgerEntry = this.appendLedger({
      at,
      action: 'publish',
      who: req.supervisorId,
      templateId: req.templateId,
      fromRev: prevRev,
      toRev: nextRev,
      reason: req.reason,
      digestSha256: sha256(versionedYaml),
    });

    return {
      ok: true,
      templateId: req.templateId,
      activeRev: nextRev,
      versionedId: `${req.templateId}@${nextRev}`,
      snapshots: check.snapshots,
      ledgerEntry,
    };
  }

  /** Roll back active revision to a previously stored `@<targetRev>` and log rollback to ledger. */
  rollbackToRevision(opts: {
    readonly supervisorId: string;
    readonly templateId: string;
    readonly targetRev: number;
    readonly reason: string;
    readonly at?: string;
  }): TemplateRollbackResult {
    const file = this.revFile(opts.templateId, opts.targetRev);
    if (!existsSync(file)) {
      return { ok: false, reason: `revision ${opts.templateId}@${opts.targetRev} not found` };
    }
    const prevRev = this.activeRevs.get(opts.templateId) ?? null;
    const yaml = readFileSync(file, 'utf8');
    const check = validateTemplateCandidate(yaml);
    if (!check.ok) {
      return { ok: false, reason: `stored revision invalid: ${check.errors.join('; ')}` };
    }
    this.activeRevs.set(opts.templateId, opts.targetRev);
    const ledgerEntry = this.appendLedger({
      at: opts.at ?? new Date().toISOString(),
      action: 'rollback',
      who: opts.supervisorId,
      templateId: opts.templateId,
      fromRev: prevRev,
      toRev: opts.targetRev,
      reason: opts.reason,
      digestSha256: sha256(yaml),
    });
    return {
      ok: true,
      templateId: opts.templateId,
      activeRev: opts.targetRev,
      yaml,
      snapshots: check.snapshots,
      ledgerEntry,
    };
  }
}
