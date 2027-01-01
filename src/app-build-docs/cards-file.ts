// Design receives only a bounded, redacted projection of the build's known state.
import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isIP } from 'node:net';
import { redactSecretText } from '../debug/secret-redaction.js';
import type { BoundedInterviewCard, ResolvedPlanningAssumption } from '../graph-runner/app-build/bounded-interview.js';

export interface CardsSnapshot {
  card?: BoundedInterviewCard;
  selections?: Readonly<Record<string, string>>;
  assumptions?: readonly ResolvedPlanningAssumption[];
  preview?: string;
  live?: string;
  undo?: boolean;
}

/** The Design card's undo event is a thin door: the act owns rollback and receives only its question. */
export async function handleAppUndo(event: Event, rollback: (question: string) => void | Promise<void>): Promise<boolean> {
  if (event.type !== 'elanous:app-undo') return false;
  const detail = detailRecord((event as Event & { detail?: unknown }).detail) ?? {};
  const question = typeof detail.question === 'string' ? safeText(detail.question) : '';
  if (!question) return false;
  event.preventDefault();
  await rollback(question);
  return true;
}

function detailRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function safeText(value: string): string {
  // Links and mail addresses can carry bearer credentials; never copy them as prose.
  const noLinks = value.replace(/\b(?:https?:\/\/|www\.)\S+/giu, '[address omitted]')
    .replace(/\b[^\s@]+@[^\s@]+\.[^\s@]+\b/gu, '[address omitted]');
  return redactSecretText(noLinks).replace(/[\u0000-\u001f\u007f]+/gu, ' ').trim().slice(0, 500);
}

function safeAddress(value: string | undefined, preview: boolean): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== '/') return undefined;
    const host = url.hostname.toLowerCase();
    if (!preview && url.protocol === 'https:' && /^[a-z0-9-]+--[a-z0-9-]+\.elanous\.app$/u.test(host)) return url.origin;
    const parts = host.split('.').map(Number);
    const privateIPv4 = isIP(host) === 4 && (parts[0] === 10 || parts[0] === 127 ||
      parts[0] === 192 && parts[1] === 168 || parts[0] === 172 && parts[1]! >= 16 && parts[1]! <= 31 ||
      parts[0] === 100 && parts[1]! >= 64 && parts[1]! <= 127);
    return privateIPv4 || host === 'localhost' || host === '[::1]' || host.endsWith('.ts.net') ? url.origin : undefined;
  } catch { return undefined; }
}

/** Write a complete snapshot, not a read-modify-write. The graph serializes its stages per source root. */
export function writeDesignCards(project: string, snapshot: CardsSnapshot): boolean {
  let temp: string | undefined;
  try {
    const questions = [
      ...(snapshot.card?.questions ?? []).filter(question => !question.when || snapshot.selections?.[question.when.question] === question.when.option),
      ...(snapshot.card?.conditionalQuestions ?? []).filter(entry =>
        Object.entries(entry.when).every(([id, value]) => snapshot.selections?.[id] === value)).map(entry => entry.question),
    ];
    const asked = questions.map(question => {
      const selected = question.options.find(option => option.id === snapshot.selections?.[question.id]);
      return { question: safeText(question.prompt), answer: safeText(selected?.label ?? '') };
    });
    const assumed = (snapshot.assumptions ?? []).filter(item => item.source === 'assumed').map(item => {
      const matches = questions.flatMap(question => {
        const selected = question.options.find(option => option.id === snapshot.selections?.[question.id]);
        return selected && (item.statement === `assumed: ${question.prompt} -> ${selected.label}`
          || item.statement === `assumed: Interview choice: ${question.prompt} -> ${selected.label}`) ? [selected] : [];
      });
      const reason = matches.length === 1 && matches[0]?.rationale ? safeText(matches[0].rationale) : '';
      return { statement: safeText(item.statement), reason: reason || 'No reason was recorded.' };
    });
    const preview = safeAddress(snapshot.preview, true);
    const live = safeAddress(snapshot.live, false);
    const doc = { questions: { asked, assumed }, app: { ...(preview ? { preview } : {}), ...(live ? { live } : {}),
      ...(snapshot.undo === undefined ? {} : { undo: snapshot.undo }) } };
    const checkDir = (path: string) => { const stat = lstatSync(path); if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('unsafe directory'); };
    checkDir(project);
    const meta = join(project, '.elanous');
    for (const path of [meta, join(meta, 'design')]) {
      try { mkdirSync(path, { mode: 0o700 }); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
      checkDir(path);
    }
    const dir = join(meta, 'design');
    temp = join(dir, `.cards-${randomUUID()}.tmp`);
    writeFileSync(temp, JSON.stringify(doc, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    renameSync(temp, join(dir, 'cards.json'));
    return true;
  } catch {
    if (temp) { try { rmSync(temp, { force: true }); } catch { /* best-effort cleanup */ } }
    return false;
  }
}
