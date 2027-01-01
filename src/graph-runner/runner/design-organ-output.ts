// WEAVE-DESIGN-ORGAN-CALL — extract a validated Design link and honest exit from elanous-design organ output.

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;
const SAFE_PROJECT_ID = /^[^\s?#&\\]{1,128}$/u;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function safeId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return SAFE_ID.test(trimmed) ? trimmed : null;
}

/** A frame's id is made from its name, in any language. Here no board is at hand to ask, so a path or a control sign is refused. */
function safeFrameId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return /^[^\p{Cc}\p{Cs}/\\]{1,128}$/u.test(trimmed) && !trimmed.includes('..') ? trimmed : null;
}

function safeProjectId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.includes('..') || !SAFE_PROJECT_ID.test(trimmed)) return null;
  return trimmed;
}

function buildDesignLink(boardId: string, frameId: string | null, projectId: string | null): string {
  const base = frameId
    ? `/design/canvas?board=${encodeURIComponent(boardId)}&frame=${encodeURIComponent(frameId)}`
    : `/design/board?id=${encodeURIComponent(boardId)}`;
  return projectId ? `${base}&project=${encodeURIComponent(projectId)}` : base;
}

function linkFromHref(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/design/canvas?') && !trimmed.startsWith('/design/board?')) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed, 'http://design.local');
  } catch {
    return null;
  }
  const projectRaw = parsed.searchParams.get('project');
  const projectId = projectRaw !== null ? safeProjectId(projectRaw) : null;
  if (projectRaw !== null && !projectId) return null;

  if (parsed.pathname === '/design/canvas') {
    const boardId = safeId(parsed.searchParams.get('board'));
    const frameId = safeFrameId(parsed.searchParams.get('frame'));
    if (!boardId || !frameId) return null;
    return buildDesignLink(boardId, frameId, projectId);
  }
  if (parsed.pathname === '/design/board') {
    const boardId = safeId(parsed.searchParams.get('id'));
    if (!boardId) return null;
    return buildDesignLink(boardId, null, projectId);
  }
  return null;
}

function extractPackage(output: unknown): Record<string, unknown> | null {
  if (!isRecord(output)) return null;
  if (isRecord(output.result) && isRecord(output.result.package)) return output.result.package;
  if (isRecord(output.package)) return output.package;
  if (Array.isArray(output.parts)) return output;
  return null;
}

function linkFromFacts(facts: Record<string, unknown>): string | null {
  const rawBoard = facts.boardId ?? facts.board_id;
  if (rawBoard !== undefined && rawBoard !== null && String(rawBoard).trim() !== '') {
    const boardId = safeId(rawBoard);
    if (!boardId) return null;
    const rawFrame = facts.frameId ?? facts.frame_id;
    let frameId: string | null = null;
    if (rawFrame !== undefined && rawFrame !== null && String(rawFrame).trim() !== '') {
      frameId = safeFrameId(rawFrame);
      if (!frameId) return null;
    }
    const rawProject = facts.projectId ?? facts.project_id;
    let projectId: string | null = null;
    if (rawProject !== undefined && rawProject !== null && String(rawProject).trim() !== '') {
      projectId = safeProjectId(rawProject);
      if (!projectId) return null;
    }
    return buildDesignLink(boardId, frameId, projectId);
  }
  const rawHref = facts.designLink ?? facts.href;
  if (typeof rawHref === 'string') return linkFromHref(rawHref);
  return null;
}

/**
 * Extract a validated Design board or frame link from an elanous-design organ package.
 * Returns null when the outcome is not done or no valid board/frame reference exists.
 */
export function designOrganLink(output: unknown): string | null {
  if (isRecord(output) && typeof output.outcome === 'string' && output.outcome !== 'done') {
    return null;
  }
  const pkg = extractPackage(output);
  if (!pkg || !Array.isArray(pkg.parts)) return null;
  const parts = pkg.parts.filter(isRecord);
  const ordered = [
    ...parts.filter((part) => part.id === 'canvas.drafts'),
    ...parts.filter((part) => part.id !== 'canvas.drafts'),
  ];
  for (const part of ordered) {
    if (!isRecord(part.facts)) continue;
    const link = linkFromFacts(part.facts);
    if (link) return link;
  }
  return null;
}

/**
 * Map an elanous-design organ output to its Weave exit.
 * Preserves needs-human without applying drafts, and refuses done without a usable Design link.
 */
export function designOrganExit(output: unknown): 'done' | 'needs-human' | 'failed' {
  if (isRecord(output) && output.outcome === 'needs-human') return 'needs-human';
  if (isRecord(output) && output.outcome === 'failed') return 'failed';
  return designOrganLink(output) !== null ? 'done' : 'failed';
}
