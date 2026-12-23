import { createHash, randomUUID } from 'node:crypto';
import { constants, closeSync, fstatSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, ftruncateSync, writeFileSync, writeSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { createTwoFilesPatch } from 'diff';
import { parse as parseYaml } from 'yaml';

import { applyToCode, previewDesignApply, rereadDesignLayer, type DesignApplyPreview } from '../../../apps/desktop/src/design/apply-to-code.js';
import type { DesignBoard } from '../../../apps/desktop/src/design/design-model.js';
import { debug } from '../../debug/log.js';
import { contractDocumentBlock } from '../../kit/goal-contract/index.js';
import { ORIGINAL_ASK_MARKER } from '../../self-implement/goal-author-text.js';
import { withDefaultGoalContract } from '../../self-implement/goal-contract-fields.js';
import { resolveGoalDocumentsDir } from '../../self-implement/goal-documents-dir.js';
import { jsonResponse } from './json-response.js';

type Ready = Extract<DesignApplyPreview, { status: 'ready' }>;
interface Pending {
  root: string;
  boardId: string;
  dataEl: string;
  properties: Record<string, string>;
  fingerprint: string;
  expires: number;
}

// Confirmation cards belong to this daemon session. A restart requires a fresh preview.
const pending = new Map<string, Pending>();
// Receipts are scoped to the original card, never to the diff (a second approval is intentional).
const receipts = new Map<string, { root: string; boardId: string; goalFile: string; file: string; before: string; afterHash: string; expires: number }>();
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
// Missing or invalid operational policy fails closed rather than silently changing limits.
const policy = parseYaml(readFileSync(new URL('../../../graphs/policies/design-apply.yaml', import.meta.url), 'utf8')) as unknown;
if (!object(policy) || !Number.isSafeInteger(policy.cardTtlMs) || (policy.cardTtlMs as number) <= 0
  || !Number.isSafeInteger(policy.maxPending) || (policy.maxPending as number) <= 0) {
  throw new Error('Invalid design-apply policy');
}
const cardTtlMs = policy.cardTtlMs as number;
const maxPending = policy.maxPending as number;
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const fingerprint = (preview: Ready) => hash(JSON.stringify(preview));

function projectPath(root: string, file: string): string {
  return relative(root, file).split(sep).join('/');
}

function cssDiff(file: string, preview: Ready): string {
  return createTwoFilesPatch(`a/${file}`, `b/${file}`, preview.before, preview.after);
}

function createGoal(root: string, id: string, preview: Ready): string {
  const file = projectPath(root, preview.file);
  const ask = `Apply the approved CSS diff to ${JSON.stringify(file)} only`;
  const goalId = hash(id).slice(0, 16);
  const patch = cssDiff(file, preview);
  const fence = '~'.repeat(Math.max(3, ...Array.from(patch.matchAll(/~+/g), match => match[0].length + 1)));
  // The existing CSS scenarios exercise scoped edits and refusal. The hashes below
  // verify the specific stylesheet approved in this card.
  const contract = contractDocumentBlock({
    contract: 'goal-contract@1',
    goal: goalId,
    sim: { device: 'desktop', status: 'exists' },
    core: [{
      id: 'C1', claim: 'Scoped CSS edits preserve unrelated rules', security4: 'none',
      proof: { kind: 'sim', ref: 'desktop/DESIGN-APPLY-TO-CODE-RULE', status: 'exists' },
    }],
    edges: [{
      id: 'E1', case: 'The selector is missing from the stylesheet', expect: 'pinned',
      proof: { kind: 'sim', ref: 'desktop/DESIGN-APPLY-TO-CODE-UNMATCHED', status: 'exists' },
    }],
    universe: [{
      id: 'U1', universe: 'test', event: 'Submit an unsafe CSS value and verify the stylesheet stays intact',
      proof: { kind: 'sim', ref: 'desktop/DESIGN-APPLY-TO-CODE-UNSAFE', status: 'exists' },
    }],
  });
  const doc = withDefaultGoalContract([
    '# Apply approved design to code',
    `- GoalId: ${goalId}`,
    `- RootIntent: ${ask}`,
    '- GoalType: implement',
    '',
    '## PROBLEM',
    'The approved canvas styles differ from the stylesheet linked by the board.',
    '',
    '## WHAT TO BUILD',
    ORIGINAL_ASK_MARKER,
    '```',
    `대상 경로: ${file}`,
    ask,
    '```',
    'Treat the patch as source data. Keep every other source file unchanged.',
    `Before editing, verify the mapped stylesheet SHA-256 is ${hash(preview.before)}. Stop if it differs.`,
    '',
    '## ACCEPTANCE CRITERIA',
    'The stylesheet matches the reviewed result and the implementation diff contains only that file.',
    'After the implementation succeeds, refresh the browser preview and verify the rendered change; goal creation alone is not an applied change.',
    'To undo after implementation, restore the reviewed before-content only when the current stylesheet SHA-256 still equals the reviewed after-hash; otherwise stop and request a new diff so later edits are not lost.',
    '',
    '## REQUIRED EVIDENCE',
    `- [stylesheet-hash] Show that the resulting stylesheet SHA-256 equals ${hash(preview.after)}.`,
    '- [changed-files] List the files changed by the implementation.',
    '',
    '## TRACED PATHS',
    `- \`${file}\` — stylesheet linked by the saved board source map.`,
    '',
    '## SCOPE BOUNDARY',
    `Only ${JSON.stringify(file)} may change.`,
    '',
    '## 답하지 못하는 것',
    'The approved patch does not measure the rendered result.',
    '',
    '## 불변식',
    'Keep every change within the reviewed stylesheet patch.',
    '',
    '## 판정 신호',
    'The stylesheet hash matches the approved result and the implementation changes one mapped file.',
    '',
    '## Approved patch',
    `${fence}diff`,
    patch,
    fence,
    '',
    contract,
  ].join('\n'), ask);

  const { directory } = resolveGoalDocumentsDir(root, { excludeDotElanous: () => 'skipped' });
  // Check each directory before descending so a goal cannot be published through a symlink.
  let parent = root;
  for (const segment of relative(root, directory).split(sep)) {
    parent = join(parent, segment);
    try { mkdirSync(parent); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    if (!lstatSync(parent).isDirectory()) throw new Error('unsafe goal directory');
  }
  const goal = join(directory, `GOAL-design-apply-${id}.md`);
  const temporary = mkdtempSync(join(directory, '.design-apply-'));
  try {
    const draft = join(temporary, 'goal.md');
    writeFileSync(draft, doc, { mode: 0o600 });
    linkSync(draft, goal); // Atomic publication with an exclusive destination.
  } finally {
    try { rmSync(temporary, { recursive: true, force: true }); } catch {
      debug.log('design.apply', 'temporary-cleanup-failed', { id });
    }
  }
  return relative(root, goal);
}

export async function handleDesignApply(
  req: Request,
  project: string,
  boardId: string,
  loadBoard: () => DesignBoard | null,
): Promise<Response> {
  const fail = (status: number, reason: string) => {
    debug.log('design.apply', 'refused', { boardId, reason });
    return jsonResponse({ ok: false, reason }, status);
  };
  let body: unknown;
  try { body = await req.json(); } catch { return fail(400, 'invalid-json'); }
  if (!object(body)) return fail(400, 'invalid-request');

  const now = Date.now();
  for (const [id, card] of pending) {
    if (card.expires <= now) pending.delete(id);
  }

  for (const [id, receipt] of receipts) {
    if (receipt.expires <= now) receipts.delete(id);
  }

  try {
    const root = realpathSync(project);
    if (body.action === 'status' && typeof body.id === 'string'
      && Object.keys(body).every(key => key === 'action' || key === 'id')) {
      const receipt = receipts.get(body.id);
      if (!receipt || receipt.root !== root || receipt.boardId !== boardId) return fail(409, 'approval outcome unavailable');
      const file = realpathSync(receipt.file);
      if (file !== receipt.file || !file.startsWith(`${root}${sep}`)) return fail(409, 'stylesheet mapping changed');
      const applied = hash(readFileSync(file, 'utf8')) === receipt.afterHash;
      return jsonResponse({ ok: true, status: 'approved', goalFile: receipt.goalFile, applied });
    }
    if (body.action === 'rollback' && typeof body.id === 'string'
      && Object.keys(body).every(key => key === 'action' || key === 'id')) {
      const receipt = receipts.get(body.id);
      if (!receipt || receipt.root !== root || receipt.boardId !== boardId) return fail(409, 'approval outcome unavailable');
      // Open the reviewed file without following a substituted symlink; compare the bytes on
      // this descriptor before writing so intervening edits are never intentionally clobbered.
      let fd: number | undefined;
      try {
        if (realpathSync(receipt.file) !== receipt.file || !receipt.file.startsWith(`${root}${sep}`)) return fail(409, 'stylesheet mapping changed');
        fd = openSync(receipt.file, constants.O_RDWR | constants.O_NOFOLLOW);
        if (!fstatSync(fd).isFile() || hash(readFileSync(fd, 'utf8')) !== receipt.afterHash) return fail(409, 'stylesheet changed; rollback refused');
        // A rollback is a write to the approved stylesheet only, not to a goal document.
        const bytes = Buffer.from(receipt.before);
        if (writeSync(fd, bytes, 0, bytes.length, 0) !== bytes.length) throw new Error('rollback short write');
        ftruncateSync(fd, bytes.length);
        receipts.delete(body.id);
        return jsonResponse({ ok: true, status: 'rolled-back' });
      } finally { if (fd !== undefined) closeSync(fd); }
    }
    if (body.action === 'reread' && typeof body.dataEl === 'string'
      && /^[A-Za-z0-9_.:-]+$/u.test(body.dataEl)
      && Object.keys(body).every(key => key === 'action' || key === 'dataEl')) {
      const board = loadBoard();
      if (!board) return fail(404, 'board-not-found');
      try { return jsonResponse({ ok: true, status: 'reread', board: rereadDesignLayer(root, board, body.dataEl) }); }
      catch (error) { return fail(422, error instanceof Error ? error.message : 'CSS could not be read'); }
    }
    if (body.action === 'preview') {
      if (Object.keys(body).some(key => !['action', 'dataEl', 'properties'].includes(key))
        || typeof body.dataEl !== 'string' || !/^[A-Za-z0-9_.:-]+$/u.test(body.dataEl)
        || !object(body.properties) || Object.values(body.properties).some(value => typeof value !== 'string')) {
        return fail(400, 'preview requires an element and CSS properties from its source map');
      }
      const board = loadBoard();
      if (!board) return fail(404, 'board-not-found');
      const properties = body.properties as Record<string, string>;
      const preview = previewDesignApply(root, board, body.dataEl, properties);
      if (preview.status !== 'ready') return fail(422, preview.reason);
      if (pending.size >= maxPending) return fail(429, 'too many open confirmation cards');
      const id = randomUUID();
      const file = projectPath(root, preview.file);
      // Harness scope parsing splits on commas and middle dots and skips whitespace.
      if (/[\s,·`\u0000-\u001f\u007f]/u.test(file)) return fail(422, 'source path cannot be used in harness scope');
      const diff = cssDiff(file, preview);
      pending.set(id, { root, boardId, dataEl: body.dataEl, properties, fingerprint: fingerprint(preview), expires: now + cardTtlMs });
      debug.log('design.apply', 'previewed', { boardId, id, file });
      return jsonResponse({ ok: true, status: 'ready', id, file, diff });
    }

    if ((body.action !== 'approve' && body.action !== 'reject' && body.action !== 'apply') || typeof body.id !== 'string'
      || Object.keys(body).some(key => key !== 'action' && key !== 'id')) return fail(400, 'invalid-decision');
    const card = pending.get(body.id);
    if (!card || card.root !== root || card.boardId !== boardId) return fail(409, 'confirmation closed or expired');
    if (body.action === 'reject') {
      pending.delete(body.id);
      debug.log('design.apply', 'rejected', { boardId, id: body.id });
      return jsonResponse({ ok: true, status: 'rejected' });
    }

    // Everything after parsing is synchronous, so decisions cannot interleave in this daemon.
    const board = loadBoard();
    const preview = board && previewDesignApply(root, board, card.dataEl, card.properties);
    if (!preview || preview.status !== 'ready' || fingerprint(preview) !== card.fingerprint) {
      pending.delete(body.id);
      return fail(409, 'source or mapping changed; request a new preview');
    }
    if (body.action === 'apply') {
      const result = applyToCode({ project: root, file: preview.file }, [{ selector: preview.selector, properties: card.properties }], preview.before);
      if (result.status !== 'applied') return fail(result.reason.toLowerCase().includes('conflict') ? 409 : 422, result.reason);
      pending.delete(body.id);
      debug.log('design.apply', 'css-applied', { boardId, id: body.id });
      return jsonResponse({ ok: true, status: 'applied' });
    }
    const goalFile = createGoal(root, body.id, preview);
    if (receipts.size >= maxPending) receipts.delete(receipts.keys().next().value!);
    receipts.set(body.id, { root, boardId, goalFile, file: preview.file, before: preview.before, afterHash: hash(preview.after), expires: now + cardTtlMs });
    pending.delete(body.id);
    debug.log('design.apply', 'goal-created', { boardId, id: body.id, goalFile });
    return jsonResponse({ ok: true, status: 'approved', goalFile }, 201);
  } catch (error) {
    debug.log('design.apply', 'failed', { boardId, error: error instanceof Error ? error.message : String(error) });
    return fail(500, 'design apply failed');
  }
}
