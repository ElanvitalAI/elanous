import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { toolSurface } from '../../../boot/daemon-tools/index.js';
import { START_TOOLS } from '../../../acp/coding-agent-ask.js';
import { OPEN_ASKED, OPEN_TOLD } from '../../../acp/open-tool-ask.js';
import { requiresAcpToolApproval } from '../../../acp/tool-approval.js';
import { NOT_ASKED } from '../../../acp/tool-reach.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-E9CDF3C96B6E9A8D6B4C1A43-PROOF',
  title: 'Widest tool surface has an answer for every tool',
  async run(ctx) {
    const sentinel = join(ctx.universeRoot, 'unrelated-pr-change.txt');
    writeFileSync(sentinel, 'unrelated change remains intact');
    const names = toolSurface('webterm').specs.map(spec => spec.name);
    const missing = names.filter(name => !requiresAcpToolApproval(name) && !(typeof NOT_ASKED[name] === 'string' && NOT_ASKED[name].trim()));
    const wrongStarts = [...START_TOOLS].filter(name => !NOT_ASKED[name]?.startsWith('asked in the chat'));
    const wrongAsked = [...OPEN_ASKED].filter(name => !NOT_ASKED[name]?.startsWith('asked in the owner chat'));
    const wrongTold = [...OPEN_TOLD].filter(name => !NOT_ASKED[name]?.includes('told in one line'));
    if (!names.includes('SpawnCodingAgentHeadless')) return { ok: false, diff: 'widest surface was not built' };
    if (missing.length || wrongStarts.length || wrongAsked.length || wrongTold.length) return { ok: false, diff: `uncovered or incorrectly described tools: ${[...missing, ...wrongStarts, ...wrongAsked, ...wrongTold].join(', ')}` };
    if (readFileSync(sentinel, 'utf8') !== 'unrelated change remains intact') return { ok: false, diff: 'unrelated change was altered' };
    return { ok: true };
  },
}];
