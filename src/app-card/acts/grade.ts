import { randomUUID } from 'node:crypto';
import { appLinkGrade, changeAppLinkGrade } from '../../nexus/api/design-link.js';
import { fingerGap, gapAnswer } from '../../nexus/api/finger-of-request.js';
import { gradeDisplay } from '../grade.js';

// Questions live briefly on this server and are bound to the app, old grade and new grade.
type PageGrade = 'private' | 'link';
const pending = new Map<string, { app: string; from: PageGrade; to: PageGrade; until: number }>();
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

/** Owner-only route: currently only one-page apps, whose link door can enforce these grades. */
export async function gradeAct(req: Request, app: string, dir?: string): Promise<Response> {
  const body = await req.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || (body.grade !== 'private' && body.grade !== 'link')) return json({ error: 'grade-unavailable' }, 400);
  const to = body.grade;
  const from = appLinkGrade(app, dir);
  if (body.confirm === undefined) {
    for (const [id, row] of pending) if (row.until <= Date.now()) pending.delete(id);
    const id = randomUUID();
    pending.set(id, { app, from, to, until: Date.now() + 300_000 });
    return json({ question: `접근 범위를 ${gradeDisplay(to).label}으로 바꿀까요? ${gradeDisplay(to).who}.`, questionId: id, from, grade: to });
  }
  if (typeof body.confirm !== 'string') return json({ error: 'question-required' }, 403);
  const question = pending.get(body.confirm);
  if (!question || question.until <= Date.now() || question.app !== app || question.from !== from || question.to !== to) {
    pending.delete(body.confirm);
    return json({ error: 'question-expired-or-changed' }, 409);
  }
  const proof = fingerGap(req, body, { kind: 'workflow', id: `app-grade:${app}:${from}:${to}:${body.confirm}`, answer: 'change',
    text: `접근 범위를 ${gradeDisplay(to).label}으로 바꿀까요? ${gradeDisplay(to).who}.` });
  if (proof.gap) return gapAnswer(req, proof.gap);
  pending.delete(body.confirm);
  if (!changeAppLinkGrade(app, from, to, dir)) return json({ error: 'grade-changed' }, 409);
  return json({ ok: true, grade: to, message: gradeDisplay(to).who });
}
