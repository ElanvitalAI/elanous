// kit/elan-organ/html-report — an organ member writes an HTML report from its pack's template and the organ's own artifacts
// (ORGAN-HTML-REPORT).
// S: an agent team (organ) hands in a workbook, a markdown note and a PDF. The chat shows an HTML artifact inline
//    (OrganRunCard → HtmlArtifactCard), but no organ wrote HTML: the one page people liked was hand-built after the run.
// C: hand-built pages drift from the checked numbers, and a pack cannot carry new code (plugin code is frozen) to render one.
// Q: can a pack declare «this template ⊕ these upstream artifacts → <id>.html» in YAML, with every number computed by code
//    and written back-readable, so the captain checks the page against the source workbook like any other part?
// A: graph node `handler:organ-html-report` (built-in · any pack graph) — `input.template` (a file inside the pack) is filled
//    from `input.data` bindings over the member's upstream artifacts (facts · JSON file · a list of parts) and optional
//    narrative lines from an earlier node (an LLM writes only sentences; a missing/failed narrative falls back to the
//    template's own code-made line). Numbers the template marks `data-fact="<name>"` are read back from the delivered file by
//    the aggregate (`package.parts[].html.facts` · aggregate-package.ts), and a check with `each:` compares them to the source.
// 세 얼굴: 관측 = the envelope (facts · narrative source) ⊕ the delivered file / 판단 근거 = the pack's template ⊕ upstream
//          artifacts (no hand-written number) / 수복과 인계 = a missing binding or unreadable template fails the node with its
//          reason (the graph's autopsy) · a page whose marked numbers differ from the source fails the captain's check → the
//          owner role redoes it.
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import type { InProcessHandler } from '../../graph-runner/in-process-registry.js';
import { parse, type DefaultTreeAdapterMap } from 'parse5';
import { artifactIdPattern } from './artifact.js';

type Json = unknown;
const obj = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (v: unknown): string => String(v ?? '').replace(/[&<>"']/gu, c => ESC[c]!);

function lookup(path: string, scopes: readonly Record<string, Json>[]): Json {
  if (path === 'this' || path === '.') return scopes[0]?.['this'];
  const [head, ...rest] = path.split('.');
  for (const scope of scopes) {
    if (!Object.hasOwn(scope, head!)) continue;
    let v: Json = scope[head!];
    for (const key of rest) v = Array.isArray(v) ? (key === 'length' ? v.length : /^\d+$/u.test(key) ? v[Number(key)] : undefined) : obj(v)[key];
    return v;
  }
  return undefined;
}

const finite = (v: Json): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
};
/** A number as people read it: thousands separated, at most two decimals (a template's `{{num x}}`). */
export const formatNumber = (v: Json): string => {
  const n = finite(v);
  return n === undefined ? '' : n.toLocaleString('en-US', { maximumFractionDigits: 2 });
};

/** `{{name args…}}` helpers — the only arithmetic a template has (KPI ratios and bar widths come from code, never from a model). */
const helpers: Record<string, (args: Json[], labels: Record<string, string>) => string> = {
  num: ([v]) => formatNumber(v),
  // a/b as a percentage, one decimal (0 when b is 0 or missing — an empty bar, never NaN in a style attribute)
  pct: ([a, b]) => { const x = finite(a), y = finite(b); return x === undefined || !y ? '0' : String(Math.round((x / y) * 1000) / 10); },
  label: ([v], labels) => labels[String(v)] ?? String(v ?? ''),
  // a − b − … (e.g. «on track» = tasks − delayed − at risk); any non-number → empty
  sub: ([a, ...rest]) => { const xs = [a, ...rest].map(finite); return xs.some(x => x === undefined) ? '' : formatNumber(xs.reduce((t, x, i) => i ? t! - x! : x!, 0)); },
};

type Token = { t: 'text'; v: string } | { t: 'var'; v: string } | { t: 'open'; kind: 'each' | 'if' | 'unless'; v: string } | { t: 'else' } | { t: 'close'; kind: string };
function tokenize(template: string): Token[] {
  const out: Token[] = []; const re = /\{\{\s*([#/]?)([^}]*?)\s*\}\}/gu; let at = 0;
  for (const m of template.matchAll(re)) {
    if (m.index! > at) out.push({ t: 'text', v: template.slice(at, m.index) });
    at = m.index! + m[0].length;
    const [sigil, body] = [m[1]!, m[2]!.trim()];
    if (sigil === '#') {
      const [kind, ...rest] = body.split(/\s+/u);
      if (kind !== 'each' && kind !== 'if' && kind !== 'unless') throw new Error(`template: unknown block {{#${kind}}}`);
      out.push({ t: 'open', kind, v: rest.join(' ') });
    } else if (sigil === '/') out.push({ t: 'close', kind: body });
    else if (body === 'else') out.push({ t: 'else' });
    else out.push({ t: 'var', v: body });
  }
  if (at < template.length) out.push({ t: 'text', v: template.slice(at) });
  return out;
}

type Node = { t: 'text'; v: string } | { t: 'var'; v: string } | { t: 'block'; kind: 'each' | 'if' | 'unless'; v: string; body: Node[]; alt: Node[] };
function parseTemplate(tokens: Token[]): Node[] {
  let i = 0;
  const walk = (closing?: string): { body: Node[]; alt: Node[] } => {
    const body: Node[] = []; const alt: Node[] = []; let into = body;
    while (i < tokens.length) {
      const tk = tokens[i++]!;
      if (tk.t === 'text' || tk.t === 'var') into.push(tk);
      else if (tk.t === 'open') { const inner = walk(tk.kind); into.push({ t: 'block', kind: tk.kind, v: tk.v, ...inner }); }
      else if (tk.t === 'else') { if (!closing) throw new Error('template: {{else}} outside a block'); into = alt; }
      else { if (tk.kind !== closing) throw new Error(`template: {{/${tk.kind}}} closes ${closing ? `{{#${closing}}}` : 'nothing'}`); return { body, alt }; }
    }
    if (closing) throw new Error(`template: {{#${closing}}} is never closed`);
    return { body, alt };
  };
  return walk().body;
}

/** Fill a template: `{{path}}` (escaped) · `{{num path}}` · `{{pct a b}}` · `{{sub a b …}}` · `{{label path}}` · `{{#each list}}…{{else}}…{{/each}}`
 *  (`this` · fields of the item · `@index` · `@number`) · `{{#if path}}…{{else}}…{{/if}}` · `{{#unless path}}…{{/unless}}`.
 *  No raw HTML from data: every value is escaped. Throws on a malformed template. */
export function renderReportTemplate(template: string, data: Record<string, Json>, labels: Record<string, string> = {}): string {
  const nodes = parseTemplate(tokenize(template));
  const truthy = (v: Json) => Array.isArray(v) ? v.length > 0 : !!v;
  const run = (list: Node[], scopes: Record<string, Json>[]): string => list.map(n => {
    if (n.t === 'text') return n.v;
    if (n.t === 'var') {
      const [name, ...args] = n.v.split(/\s+/u);
      if (args.length && Object.hasOwn(helpers, name!)) return escapeHtml(helpers[name!]!(args.map(a => lookup(a, scopes)), labels));
      return escapeHtml(lookup(n.v, scopes) ?? '');
    }
    const v = lookup(n.v, scopes);
    if (n.kind === 'each') {
      const items = Array.isArray(v) ? v : [];
      return items.length
        ? items.map((item, index) => run(n.body, [{ ...obj(item), this: item, '@index': index, '@number': index + 1 }, ...scopes])).join('')
        : run(n.alt, scopes);
    }
    return (n.kind === 'if' ? truthy(v) : !truthy(v)) ? run(n.body, scopes) : run(n.alt, scopes);
  }).join('');
  return run(nodes, [data]);
}

/** The numbers a delivered page marks `data-fact="<name>"`, read back from the file. A name marked twice must show one value
 *  (the KPI tile and the table total agree) — otherwise, or when its text is not a number, the fact is absent. */
export function htmlFacts(html: string, names: Readonly<Record<string, string>>): { facts: Record<string, number>; problems: string[] } {
  const seen = new Map<string, Set<string>>();
  type Node = DefaultTreeAdapterMap['node'];
  const textOf = (node: Node): string => node.nodeName === '#text' ? (node as DefaultTreeAdapterMap['textNode']).value
    : 'childNodes' in node ? node.childNodes.map(textOf).join('') : '';
  const visit = (node: Node): void => {
    if ('attrs' in node) {
      const mark = node.attrs.find(a => a.name === 'data-fact')?.value;
      if (mark) {
        const text = textOf(node).replace(/\u00a0/gu, ' ').replace(/[\s,]/gu, '');
        const set = seen.get(mark) ?? new Set<string>();
        set.add(text); seen.set(mark, set);
      }
    }
    if ('childNodes' in node) node.childNodes.forEach(visit);
  };
  visit(parse(html));
  const facts: Record<string, number> = {}; const problems: string[] = [];
  for (const [fact, mark] of Object.entries(names)) {
    const values = [...(seen.get(mark) ?? [])];
    const n = values.length === 1 && values[0] ? Number(values[0]) : NaN;
    if (!values.length) problems.push(`${fact}: no data-fact="${mark}"`);
    else if (values.length > 1) problems.push(`${fact}: data-fact="${mark}" shows ${values.join(' ≠ ')}`);
    else if (!Number.isFinite(n)) problems.push(`${fact}: data-fact="${mark}" is not a number («${values[0]}»)`);
    else facts[fact] = n;
  }
  return { facts, problems };
}

type UpstreamPart = { id: string; path: string; facts: Record<string, number | string | boolean> };
type Binding = { facts: string } | { json: string } | { each: string[] } | { value: Json };

/** Bind only declared upstream artifacts; missing inputs fail with their binding and artifact names. */
export function bindData(bindings: Readonly<Record<string, Binding>>, upstream: readonly UpstreamPart[]): Record<string, Json> {
  const part = (id: string, name: string) => { const p = upstream.find(p => p.id === id); if (!p) throw new Error(`data.${name}: missing upstream artifact «${id}»`); return p; };
  const facts = (id: string, name: string) => ({ id, key: id.split('.').at(-1), ...part(id, name).facts });
  const out: Record<string, Json> = {};
  for (const [name, b] of Object.entries(bindings)) {
    if ('facts' in b) out[name] = facts(b.facts, name);
    else if ('json' in b) { const p = part(b.json, name); out[name] = JSON.parse(readFileSync(p.path, 'utf8')); }
    else if ('each' in b) out[name] = b.each.map(id => facts(id, name));
    else out[name] = b.value;
  }
  return out;
}

/** Narrative sentences an earlier node (an LLM prompt node) wrote: string fields only, trimmed and capped at the pack's
 *  `narrative.max_chars`. Anything else = none. */
export function narrativeFrom(output: unknown, maxChars: number): Record<string, string> {
  let v: unknown = output;
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch { return {}; } }
  const o = obj(v); const src = obj(o.result ?? o.output ?? o);
  const lines = obj(src.narrative ?? src);
  return Object.fromEntries(Object.entries(lines).filter(([k, s]) => k !== 'outcome' && typeof s === 'string' && s.trim())
    .map(([k, s]) => [k, (s as string).replace(/\s+/gu, ' ').trim().slice(0, maxChars)]));
}

const inside = (root: string, path: string) => { const r = relative(root, path); return !!r && !r.startsWith('..') && !isAbsolute(r); };

/** Built-in graph handler `organ-html-report` (context.packRoot = the pack folder the member's graph came from). Node input:
 *    template: a file path inside the pack
 *    artifact: <dept>.<name> id · path: file name ending .html · title?: string
 *    data: { name: { facts: id } | { json: id } | { each: [ids] } | { value: any } } · labels?: { key: label }
 *    narrative?: { node: <earlier node id>, max_chars: n } · facts?: { name: data-fact mark } (read back into the envelope's facts)
 *    roles?: [role…] (only these members write it; others pass) */
export const organHtmlReportHandler: InProcessHandler = async (ctx) => {
  const input = obj(ctx.nodeInput);
  const context = obj(obj(ctx.input).context);
  const part = obj(context.part);
  const role = typeof part.role === 'string' ? part.role : '';
  const roles = Array.isArray(input.roles) ? input.roles.filter((r): r is string => typeof r === 'string') : null;
  if (roles && !roles.includes(role)) return { ok: true, outcome: 'ok' };
  try {
    const artifact = String(input.artifact ?? ''); const file = String(input.path ?? '');
    if (!artifactIdPattern.test(artifact)) throw new Error(`artifact: expected <dept>.<name>, got «${artifact}»`);
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*\.html$/u.test(file)) throw new Error(`path: expected a plain .html file name, got «${file}»`);
    const pack = typeof context.packRoot === 'string' ? context.packRoot : '';
    if (!pack || !existsSync(pack)) throw new Error('pack root unknown (context.packRoot)');
    const templatePath = resolve(pack, String(input.template ?? ''));
    if (!inside(realpathSync(pack), existsSync(templatePath) ? realpathSync(templatePath) : templatePath) || !existsSync(templatePath))
      throw new Error(`template «${String(input.template ?? '')}» is not a file inside the pack`);
    const workdir = obj(context.workdir);
    if (typeof workdir.runDir !== 'string') throw new Error('workdir.runDir missing');
    const upstream = (Array.isArray(part.upstream) ? part.upstream : []) as UpstreamPart[];
    const data = bindData(obj(input.data) as Record<string, Binding>, upstream);
    const said = obj(input.narrative);
    const narrativeNode = typeof said.node === 'string' ? said.node : null;
    const maxChars = Number(said.max_chars);
    if (narrativeNode && !(Number.isInteger(maxChars) && maxChars > 0)) throw new Error('narrative.max_chars: required positive integer');
    const narrative = narrativeNode ? narrativeFrom(ctx.outputs[narrativeNode], maxChars) : {};
    if (narrativeNode && Object.hasOwn(ctx.outputs, narrativeNode) && (!narrative.summary || !narrative.recommendation))
      throw new Error('narrative: expected summary and recommendation; retry the prompt node');
    const html = renderReportTemplate(readFileSync(templatePath, 'utf8'), { ...data, narrative }, obj(input.labels) as Record<string, string>);
    const marks = obj(input.facts) as Record<string, string>;
    const read = htmlFacts(html, marks);
    if (read.problems.length) throw new Error(`marked numbers unreadable: ${read.problems.join(' · ')}`);
    const dir = join(workdir.runDir, 'bodies', `html-report-${Number(context.attempt) || 1}`, 'artifacts');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, file), html);
    const facts = { ...read.facts, narrative: narrativeNode && Object.keys(narrative).length ? 'model' : 'template', bytes: Buffer.byteLength(html) };
    writeFileSync(join(dir, `${artifact}.artifact.json`), JSON.stringify({
      apiVersion: 'elanous/elan-artifact@1', id: artifact, title: typeof input.title === 'string' ? input.title : basename(file), path: file,
      kind: 'page', producedBy: { elan: String(context.elan ?? ''), template: String(context.template ?? ''), role }, version: 1, facts,
    }));
    return { ok: true, outcome: 'ok', result: { files: [`${artifact}.artifact.json`], html: join(dir, file) } };
  } catch (error) {
    return { ok: true, outcome: 'fail', result: { error: error instanceof Error ? error.message : String(error) } };
  }
};
