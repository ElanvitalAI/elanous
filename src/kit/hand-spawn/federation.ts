import { parse, parseDocument, isMap, isSeq } from 'yaml';
import type { ModelPlan, SpawnRuntime } from './policy.js';

// ── federation.yaml (comments kept) ─────────────────────────────────────────────────────────────────────────────────────

export interface FederationHandDecl { readonly runtime: SpawnRuntime; readonly host: string; readonly model?: string; readonly provider?: string }

// The declaration is a hand-kept file (aligned trailing comments · 대표 reads it): the hand's lines are inserted / removed as TEXT so
// every other byte stays as it was (12-02 live: a full re-serialisation moved each trailing comment onto its own line). Only when
// the layout is not the plain block form does it fall back to the YAML document (comments kept, layout normalised).

const indentOf = (l: string): number => l.length - l.trimStart().length;
const isContent = (l: string): boolean => l.trim() !== '' && !l.trim().startsWith('#');
const keyLine = (l: string, key: string, indent: number): boolean => indentOf(l) === indent && new RegExp(`^\\s*${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:\\s*(#.*)?$`).test(l);

/** [start, end) of the block under a key line at `indent` (its children = the following lines indented deeper · blank lines inside). */
function blockOf(lines: readonly string[], key: string, indent: number, from = 0, to = lines.length): { start: number; end: number } | null {
  const start = lines.findIndex((l, i) => i >= from && i < to && keyLine(l, key, indent));
  if (start < 0) return null;
  let end = start + 1;
  for (let i = start + 1; i < to; i++) { if (isContent(lines[i]!) && indentOf(lines[i]!) <= indent) break; if (isContent(lines[i]!)) end = i + 1; }
  return { start, end };
}

function textWithHand(text: string, seat: string, decl: FederationHandDecl, space: string): string | null {
  const lines = text.split('\n');
  const seats = blockOf(lines, 'seats', 0);
  const spaces = blockOf(lines, 'spaces', 0);
  if (!seats || !spaces) return null;
  const child = lines.slice(seats.start + 1, seats.end).find(isContent);
  const ind = child ? indentOf(child) : 2;
  const pad = (n: number) => ' '.repeat(ind * n);
  const sp = blockOf(lines, space, ind, spaces.start + 1, spaces.end);
  const list = sp ? blockOf(lines, 'seats', ind * 2, sp.start + 1, sp.end) : null;
  if (!list) return null;
  const items = lines.slice(list.start + 1, list.end).filter(isContent);
  if (!items.length || !items.every((l) => /^\s*- [A-Z0-9-]+\s*(#.*)?$/.test(l))) return null;
  const itemPad = ' '.repeat(indentOf(items[0]!));
  const out = [...lines];
  const listed = items.some((l) => new RegExp(`^\\s*- ${seat}\\s*(#.*)?$`).test(l));
  const edits: Array<{ at: number; add: string[] }> = [];
  if (!listed) edits.push({ at: list.end, add: [`${itemPad}- ${seat}`] });
  if (!lines.slice(seats.start + 1, seats.end).some((l) => keyLine(l, seat, ind))) {
    edits.push({ at: seats.end, add: [
      `${pad(1)}${seat}:`, `${pad(2)}runtime: ${decl.runtime}`, ...(decl.provider ? [`${pad(2)}provider: ${decl.provider}`] : []), ...(decl.model ? [`${pad(2)}model: ${decl.model}`] : []),
      `${pad(2)}host: ${decl.host}`, `${pad(2)}remote:`, `${pad(3)}allowed: true`, `${pad(3)}hosts:`, `${pad(4)}- ${decl.host}`,
    ] });
  }
  for (const e of edits.sort((a, b) => b.at - a.at)) out.splice(e.at, 0, ...e.add); // the later insert first — indexes hold
  return out.join('\n');
}

function docWithHand(text: string, seat: string, decl: FederationHandDecl, space: string): string {
  const doc = parseDocument(text);
  if (doc.errors.length) throw new Error(`federation.yaml: ${doc.errors[0]!.message}`);
  if (!doc.hasIn(['seats', seat])) {
    doc.setIn(['seats', seat], doc.createNode({ runtime: decl.runtime, ...(decl.provider ? { provider: decl.provider } : {}), ...(decl.model ? { model: decl.model } : {}),
      host: decl.host, remote: { allowed: true, hosts: [decl.host] } }));
  }
  const list = doc.getIn(['spaces', space, 'seats']);
  if (isSeq(list)) { if (!list.items.some((i) => String((i as { value?: unknown }).value ?? i) === seat)) list.add(doc.createNode(seat)); }
  else if (!list) {
    const sp = doc.getIn(['spaces', space]);
    if (isMap(sp) || sp === undefined || sp === null) doc.setIn(['spaces', space, 'seats'], doc.createNode([seat]));
  }
  return String(doc);
}

const declaredAs = (text: string, seat: string, space: string): { row: unknown; listed: boolean } => {
  const d = parse(text) as { seats?: Record<string, unknown>; spaces?: Record<string, { seats?: unknown }> } | null;
  const list = d?.spaces?.[space]?.seats;
  return { row: d?.seats?.[seat], listed: Array.isArray(list) && list.includes(seat) };
};

/** Add the hand to seats ⊕ spaces.<space>.seats. Pure: text → text. Every other line is kept byte for byte (text insert); an
 *  existing seat row is kept. Falls back to the YAML document only for a layout the text insert does not know. */
export function federationWithHand(text: string, seat: string, decl: FederationHandDecl, space: string): string {
  const doc = parseDocument(text);
  if (doc.errors.length) throw new Error(`federation.yaml: ${doc.errors[0]!.message}`);
  // Workspace validation requires a matching SSH declaration for the new remote seat.
  // The probe already used this SSH name. Never replace a configured alias.
  if (!doc.hasIn(['hosts', decl.host]) && !doc.hasIn(['seats', seat])) {
    const lines = text.split('\n');
    const hosts = blockOf(lines, 'hosts', 0);
    const marker = `# hand-spawn:${seat}`;
    if (hosts) {
      const child = lines.slice(hosts.start + 1, hosts.end).find(isContent);
      const indent = child ? indentOf(child) : 2;
      lines.splice(hosts.end, 0, ' '.repeat(indent) + JSON.stringify(decl.host) + ': { ssh: ' + JSON.stringify(decl.host) + ` } ${marker}`);
      text = lines.join('\n');
    } else if (!doc.has('hosts')) {
      text = `hosts: # hand-spawn-created\n  ${JSON.stringify(decl.host)}: { ssh: ${JSON.stringify(decl.host)} } ${marker}\n` + text;
    } else {
      // Unsupported inline layout: preserve existing behavior without claiming ownership.
      doc.setIn(['hosts', decl.host], doc.createNode({ ssh: decl.host }));
      text = String(doc);
    }
  }
  const viaText = textWithHand(text, seat, decl, space);
  if (viaText !== null) {
    try { const got = declaredAs(viaText, seat, space); if (got.row && got.listed && !parseDocument(viaText).errors.length) return viaText; } catch { /* fall back */ }
  }
  return docWithHand(text, seat, decl, space);
}

/** Remove the hand from seats ⊕ spaces.<space>.seats. Pure: its lines go, every other line stays (document fallback otherwise). */
export function federationWithoutHand(text: string, seat: string, space: string): string {
  const doc = parseDocument(text);
  if (doc.errors.length) throw new Error(`federation.yaml: ${doc.errors[0]!.message}`);
  // Remove only the exact host row we created, and only if no other seat refers to it.
  const data = doc.toJS() as { seats?: Record<string, { host?: string; remote?: { hosts?: unknown } }> } | null;
  const host = data?.seats?.[seat]?.host;
  if (typeof host === 'string') {
    const used = Object.entries(data?.seats ?? {}).some(([name, row]) => name !== seat &&
      (row?.host === host || (Array.isArray(row?.remote?.hosts) && row.remote.hosts.includes(host))));
    if (!used) {
      const lines = text.split('\n');
      const hosts = blockOf(lines, 'hosts', 0);
      const expected = `${JSON.stringify(host)}: { ssh: ${JSON.stringify(host)} } # hand-spawn:${seat}`;
      const i = hosts ? lines.findIndex((line, n) => n > hosts.start && n < hosts.end && line.trim() === expected) : -1;
      if (i >= 0) {
        lines.splice(i, 1);
        if (hosts && lines[hosts.start] === 'hosts: # hand-spawn-created' &&
            lines.slice(hosts.start + 1, hosts.end - 1).every(line => line.trim() === '')) lines.splice(hosts.start, 1);
        text = lines.join('\n');
      }
    }
  }
  const lines = text.split('\n');
  const seats = blockOf(lines, 'seats', 0);
  const spaces = blockOf(lines, 'spaces', 0);
  if (seats && spaces) {
    const child = lines.slice(seats.start + 1, seats.end).find(isContent);
    const ind = child ? indentOf(child) : 2;
    const row = blockOf(lines, seat, ind, seats.start + 1, seats.end);
    const sp = blockOf(lines, space, ind, spaces.start + 1, spaces.end);
    const list = sp ? blockOf(lines, 'seats', ind * 2, sp.start + 1, sp.end) : null;
    const item = list ? lines.findIndex((l, i) => i > list.start && i < list.end && new RegExp(`^\\s*- ${seat}\\s*(#.*)?$`).test(l)) : -1;
    const drop = new Set<number>([...(item >= 0 ? [item] : []), ...(row ? Array.from({ length: row.end - row.start }, (_, k) => row.start + k) : [])]);
    const out = lines.filter((_, i) => !drop.has(i)).join('\n');
    try { const got = declaredAs(out, seat, space); if (!got.row && !got.listed && !parseDocument(out).errors.length) return out; } catch { /* fall back */ }
  }
  if (doc.hasIn(['seats', seat])) doc.deleteIn(['seats', seat]);
  const list = doc.getIn(['spaces', space, 'seats']);
  if (isSeq(list)) { const i = list.items.findIndex((x) => String((x as { value?: unknown }).value ?? x) === seat); if (i >= 0) list.delete(i); }
  return String(doc);
}

/** The federation seat runtime word for a spawn runtime (federation.yaml says claude · codex · agy · eln). */
export function federationDecl(plan: ModelPlan, host: string): FederationHandDecl {
  return { runtime: plan.runtime, host, ...(plan.modelId ? { model: plan.modelId } : {}), ...(plan.provider ? { provider: plan.provider } : {}) };
}
