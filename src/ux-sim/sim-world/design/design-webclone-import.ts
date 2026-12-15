import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { parse } from 'yaml';
import { handleDesignBoards } from '../../../nexus/api/design-boards.js';
import { DESIGN_BOARDS_PATH } from '../../../nexus/api/rest-route-paths.js';
import type { SimWorldScenario } from '../types.js';

interface Policy {
  scenarios: { id: string }[];
  fixture: {
    requestBase: string;
    boardId: string;
    action: string;
    pack: {
      spec: unknown;
      tokens: { customProperties: Record<string, string>; roles: Record<string, unknown> };
    };
    damagedRole: string;
    unrelatedUrl: string;
    accents: string[];
    expected: {
      created: number;
      refused: number;
      missing: number;
      frames: number;
      layers: number;
      refusedLayers: number;
      unrelated: number;
      unrelatedReason: string;
      reason: string;
      detail: string;
      firstBounds: Record<string, number>;
      headingFontRef: string;
      headingFontSize: string;
      headingForegroundRef: string;
      headingForeground: string;
      buttonFillRef: string;
      buttonFill: string;
    };
  };
}

const policy = parse(readFileSync(new URL('../../worlds/packs/design/design-webclone-import.yaml', import.meta.url), 'utf8')) as Policy;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: policy.scenarios[0]!.id,
  title: 'Offline WebClone extraction becomes an editable canvas',
  async run(ctx) {
    const { action, requestBase, boardId, damagedRole, unrelatedUrl, expected, accents } = policy.fixture;
    const pack = structuredClone(policy.fixture.pack);
    const accent = accents[ctx.seed % accents.length]!;
    pack.tokens.customProperties['--primary'] = accent;
    const deps = {
      resolveRepository: () => ({ repoRoot: ctx.universeRoot, repoSource: 'config' as const }),
      newId: () => boardId,
    };
    const submit = (input: unknown) => handleDesignBoards(new Request(new URL(DESIGN_BOARDS_PATH, requestBase), {
      method: 'POST', body: JSON.stringify({ action, pack: input }),
    }), DESIGN_BOARDS_PATH, deps);
    const reopen = () => {
      const path = `${DESIGN_BOARDS_PATH}/${boardId}`;
      return handleDesignBoards(new Request(new URL(path, requestBase)), path, deps);
    };

    const refusal = await submit({
      ...pack, tokens: { ...pack.tokens, roles: { ...pack.tokens.roles, [damagedRole]: { __box: null } } },
    });
    const rejected = await refusal.json();
    const unrelated = await submit({ ...pack, tokens: { ...pack.tokens, requestedUrl: unrelatedUrl } });
    const unrelatedResult = await unrelated.json();
    const missing = await reopen();
    const created = await submit(pack);
    const reopened = await (await reopen()).json();
    const board = reopened.board;
    const frame = board?.frames?.[0];
    const heading = frame?.layers?.[0]?.tokenRefs;
    const button = frame?.layers?.[1]?.tokenRefs;
    const evidence = {
      created: created.status,
      refused: refusal.status,
      missing: missing.status,
      frames: board?.frames?.length,
      layers: frame?.layers?.length,
      refusedLayers: rejected.layerCount,
      unrelated: unrelated.status,
      unrelatedReason: unrelatedResult.errors?.[0]?.split(':')[0],
      reason: rejected.reason,
      detail: rejected.errors?.[0]?.split(':')[0],
      firstBounds: frame?.layers?.[0]?.bounds,
      headingFontRef: heading?.fontSize,
      headingFontSize: board?.themeTokens?.[heading?.fontSize],
      headingForegroundRef: heading?.foreground,
      headingForeground: board?.themeTokens?.[heading?.foreground],
      buttonFillRef: button?.fill,
      buttonFill: board?.themeTokens?.[button?.fill],
      accent: board?.themeTokens?.['--accent'],
    };
    ctx.recorder.event('design.webclone-import', evidence);
    return isDeepStrictEqual(evidence, { ...expected, accent })
      ? { ok: true } : { ok: false, reason: 'import evidence mismatch', diff: JSON.stringify(evidence) };
  },
}];
