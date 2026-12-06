// DESKTOP-WORK-CANVAS · ARTIFACTS-LEDGER — `eln artifacts list|show` and `eln organs list|board|events|replay`: the CLI twin
// of the daemon's /v1/artifacts and /v1/organs surface (owner credential · the same address and token as every daemon CLI).
// `organs replay` feeds a recorded organ-event@1 log (JSONL, a JSON array or { events:[…] }) into the daemon — at once or
// paced — so a test universe can show a real run on the Work board without running it again.
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { renderReplayPage } from '../kit/elan-organ/replay-page.js';
import { dirname, resolve } from 'node:path';
import type { Command } from 'commander';
import { ensureAuthToken } from '../auth/acp-token.js';
import { localNexusBaseUrl } from '../nexus/local-endpoint.js';

export interface WorkCanvasCliDeps {
  readonly fetch?: typeof fetch;
  readonly baseUrl?: () => string | undefined;
  readonly token?: () => string;
  readonly out?: (line: string) => void;
  readonly err?: (line: string) => void;
  readonly setExitCode?: (code: number) => void;
  readonly sleep?: (ms: number) => Promise<void>;
}

/** A recorded log: JSONL, a JSON array or { events:[…] }. */
export function parseOrganLog(text: string): Record<string, unknown>[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[') || (trimmed.startsWith('{') && !trimmed.includes('\n'))) {
    try {
      const j = JSON.parse(trimmed) as unknown;
      if (Array.isArray(j)) return j as Record<string, unknown>[];
      if (j && typeof j === 'object' && Array.isArray((j as { events?: unknown }).events)) return (j as { events: Record<string, unknown>[] }).events;
      if (j && typeof j === 'object') return [j as Record<string, unknown>];
    } catch { /* fall through to JSONL */ }
  }
  const out: Record<string, unknown>[] = [];
  for (const line of trimmed.split('\n')) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line) as Record<string, unknown>); } catch { /* a torn line */ }
  }
  return out;
}

const elapsed = (ms: number | null): string => {
  if (ms === null) return '';
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`;
};

export function registerWorkCanvasCommands(program: Command, deps: WorkCanvasCliDeps = {}): void {
  const out = deps.out ?? ((l: string) => console.log(l));
  const err = deps.err ?? ((l: string) => console.error(l));
  const setExit = deps.setExitCode ?? ((c: number) => { process.exitCode = c; });
  const doFetch = deps.fetch ?? fetch;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  const call = async (what: string, method: string, path: string, body?: unknown): Promise<Record<string, unknown> | undefined> => {
    const base = (deps.baseUrl ?? (() => localNexusBaseUrl()))();
    if (!base) { err(`${what}: Nexus is not running on this host (elanous nexus start)`); setExit(1); return undefined; }
    const res = await doFetch(`${base}${path}`, {
      method,
      headers: { authorization: `Bearer ${(deps.token ?? (() => ensureAuthToken().token))()}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const payload = await res.json().catch(() => ({})) as Record<string, unknown>;
    if (!res.ok) { err(`${what}: ${String(payload.error ?? res.status)}`); setExit(1); return undefined; }
    return payload;
  };

  const artifacts = program.command('artifacts').description('Artifacts — everything your Elans and agents produced (the Work shelf)');
  artifacts.command('list').description('Artifacts, newest first').option('--project <project>', 'Only this project').option('--organ <organ>', 'Only this organ').option('--json', 'JSON output')
    .action(async (o: { project?: string; organ?: string; json?: boolean }) => {
      const q = new URLSearchParams();
      if (o.project) q.set('project', o.project);
      if (o.organ) q.set('organ', o.organ);
      const r = await call('artifacts', 'GET', `/v1/artifacts${q.size ? `?${q}` : ''}`);
      if (!r) return;
      if (o.json) { out(JSON.stringify(r)); return; }
      const list = (r.artifacts ?? []) as Array<{ id: string; kind: string; title: string; owner: string | null; at: string; version: number; organ: string | null }>;
      if (!list.length) out('no artifacts yet');
      for (const a of list) out(`${a.id}  ${a.kind.padEnd(7)} ${a.title}${a.version > 1 ? ` (v${a.version})` : ''}  · ${a.owner ?? '—'} · ${a.at.slice(0, 16).replace('T', ' ')}${a.organ ? ` · ${a.organ}` : ''}`);
    });
  artifacts.command('show <id>').description('One artifact and its versions').option('--json', 'JSON output')
    .action(async (id: string, o: { json?: boolean }) => {
      const r = await call('artifacts', 'GET', `/v1/artifacts/${encodeURIComponent(id)}`);
      if (!r) return;
      if (o.json) { out(JSON.stringify(r)); return; }
      const a = r.artifact as { title: string; kind: string; owner: string | null; version: number; chain: { version: number; title: string; at: string }[]; sub: string | null };
      out(`${a.title} · ${a.kind} · v${a.version} · ${a.owner ?? '—'}`);
      if (a.sub) out(`  ${a.sub}`);
      for (const c of a.chain) out(`  v${c.version} ${c.title} · ${c.at.slice(0, 16).replace('T', ' ')}`);
      if (r.file) out(`  file: ${String(r.file)}`);
    });

  const organs = program.command('organs').description('Organs — Elan teams at work (the Work board)');
  organs.command('list').description('Organs on this host, latest first').option('--json', 'JSON output')
    .action(async (o: { json?: boolean }) => {
      const r = await call('organs', 'GET', '/v1/organs');
      if (!r) return;
      if (o.json) { out(JSON.stringify(r)); return; }
      const list = (r.organs ?? []) as Array<{ organ: string; title: string | null; project: string | null; lastSeq: number; dissolved: boolean }>;
      if (!list.length) out('no organs yet');
      for (const x of list) out(`${x.organ}  ${x.title ?? ''}  ${x.lastSeq} events${x.dissolved ? ' · done' : ''}${x.project ? ` · ${x.project}` : ''}`);
    });
  organs.command('board <organ>').description('The Kanban board of an organ').option('--json', 'JSON output')
    .action(async (organ: string, o: { json?: boolean }) => {
      const r = await call('organs', 'GET', `/v1/organs/${encodeURIComponent(organ)}/board`);
      if (!r) return;
      if (o.json) { out(JSON.stringify(r)); return; }
      const b = r.board as { title: string; progress: { done: number; total: number }; columns: { label: string; total: number; cards: { label: string; owner: { name: string }; kind: string; elapsedMs: number | null }[] }[] };
      out(`${b.title} · ${b.progress.done}/${b.progress.total} done`);
      for (const c of b.columns) {
        out(`${c.label} (${c.total})`);
        for (const card of c.cards) out(`  · ${card.label} — ${card.owner.name} · ${card.kind}${card.elapsedMs !== null ? ` · ${elapsed(card.elapsedMs)}` : ''}`);
      }
    });
  organs.command('events <organ>').description('The organ-event@1 lines after a seq').option('--after <seq>', 'After this seq', '0').option('--json', 'JSON output')
    .action(async (organ: string, o: { after: string; json?: boolean }) => {
      const r = await call('organs', 'GET', `/v1/organs/${encodeURIComponent(organ)}/events?after=${Number(o.after) || 0}`);
      if (!r) return;
      if (o.json) { out(JSON.stringify(r)); return; }
      for (const e of (r.events ?? []) as Array<{ seq: number; at: string; type: string; node?: string; note?: string }>) out(`#${e.seq} ${e.at.slice(11, 19)} ${e.type}${e.node ? ` ${e.node}` : ''}${e.note ? ` — ${e.note}` : ''}`);
    });
  organs.command('replay <file>').description('Feed a recorded organ-event@1 log into the daemon (the Work board shows it live)')
    .option('--organ <organ>', 'Organ id (default: the log\'s organ)')
    .option('--root <dir>', 'Folder the artifact urls are relative to (default: the log\'s folder)')
    .option('--project <project>', 'Project the artifacts belong to')
    .option('--pace-ms <ms>', 'Wait between events (0 = all at once)', '0')
    .option('--keep', 'Append to the organ instead of starting it over')
    .option('--export <dir>', 'Export a self-contained replay page')
    .action(async (file: string, o: { organ?: string; root?: string; project?: string; paceMs: string; keep?: boolean; export?: string }) => {
      const abs = resolve(file);
      let lines: Record<string, unknown>[];
      try { lines = parseOrganLog(readFileSync(abs, 'utf8')); } catch (e) { err(`organs: cannot read ${abs}: ${(e as Error).message}`); setExit(1); return; }
      if (o.export) {
        try { const html = renderReplayPage(lines); const dir = resolve(o.export); mkdirSync(dir, { recursive: true }); writeFileSync(resolve(dir, 'index.html'), html, { flag: 'wx' }); out(`exported ${lines.length} events · ${Buffer.byteLength(html)} bytes`); }
        catch (e) { err(`organs: export failed: ${(e as Error).message}`); setExit(1); }
        return;
      }
      const organ = o.organ ?? (typeof lines[0]?.organ === 'string' ? (lines[0].organ as string) : null);
      if (!organ) { err('organs: the log names no organ — pass --organ'); setExit(1); return; }
      const root = resolve(o.root ?? dirname(abs));
      const pace = Math.max(0, Number(o.paceMs) || 0);
      const head = { root, ...(o.project ? { project: o.project } : {}) };
      if (pace === 0) {
        const r = await call('organs', 'POST', `/v1/organs/${encodeURIComponent(organ)}/events`, { ...head, reset: !o.keep, events: lines });
        if (r) out(`replayed ${String(r.appended)} events into ${organ} (last seq ${String(r.lastSeq)})`);
        return;
      }
      let first = true;
      for (const line of lines) {
        const r = await call('organs', 'POST', `/v1/organs/${encodeURIComponent(organ)}/events`, { ...head, reset: first && !o.keep, events: [line] });
        if (!r) return;
        first = false;
        out(`#${String(r.lastSeq)} ${String(line.type ?? line.kind ?? '')}${typeof line.node === 'string' ? ` ${line.node}` : ''}`);
        await sleep(pace);
      }
    });
}
