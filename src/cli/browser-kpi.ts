import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir } from '../kit/ops-values/reader.js';
import { browserGroup } from '../mcp/browser-group.js';
import { estimateTokens } from '../tokens.js';
import { BROWSER_CONTRACT_RUNTIMES } from '../tool-runtime/browser-contract-runtimes.js';
import { COMPANION_BROWSER_RUNTIMES } from '../tool-runtime/companion-browser-runtimes.js';
import { DESKTOP_BROWSER_RUNTIMES } from '../tool-runtime/desktop-browser-runtimes.js';
import type { ToolRuntime } from '../tool-runtime/types.js';

const descriptor = ({ spec }: ToolRuntime) => ({
  name: spec.name, description: spec.description, inputSchema: spec.parameters,
});

/** Catalog costs, independent of local browser availability; never connects to a browser. */
export function browserTokenKpi() {
  const policy = parse(readFileSync(join(policiesDir(), 'browser-start-token-kpi.yaml'), 'utf8')) as { baseline: { start_tokens: number; name: string } & Record<string, unknown> };
  const reference = policy.baseline;
  if (!Number.isFinite(reference.start_tokens) || reference.start_tokens <= 0) {
    throw new Error('Invalid browser KPI baseline. Repair browser-start-token-kpi.yaml.');
  }
  const { start_tokens, ...metadata } = reference;
  const baseline = { ...metadata, startTokens: Math.max(1, Math.min(Number.MAX_SAFE_INTEGER, Math.round(start_tokens))) };
  const bundles = [
    { bundle: 'browser', exposure: 'grouped-startup', tools: [browserGroup] },
    { bundle: 'browser-contract', exposure: 'expanded-catalog', tools: BROWSER_CONTRACT_RUNTIMES.map(descriptor) },
    { bundle: 'desktop-browser', exposure: 'expanded-catalog', tools: DESKTOP_BROWSER_RUNTIMES.map(descriptor) },
    { bundle: 'companion-browser', exposure: 'expanded-catalog', tools: COMPANION_BROWSER_RUNTIMES.map(descriptor) },
  ].map(({ bundle, exposure, tools }) => {
    const startTokens = estimateTokens(JSON.stringify(tools));
    return { bundle, exposure, toolCount: tools.length, startTokens, baselineRatio: startTokens / baseline.startTokens };
  });
  return {
    schema: 1, baseline, measurement: 'estimated', method: 'ceil(ascii/4 + nonAscii/2) over JSON MCP tool descriptors',
    scope: 'Browser tool schemas only; expanded catalogs are charged only when disclosed, not added to grouped startup.',
    comparison: 'Indicative ratio to a historical reported reference; not a same-tokenizer benchmark or provider usage.',
    bundles,
  };
}
