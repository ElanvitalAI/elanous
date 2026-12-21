import { readFileSync } from 'node:fs';

interface Route {
  id: string;
  argv: string[];
  aliases?: string[];
  subs?: string[];
  argv0?: boolean;
  isolated?: boolean;
  special?: boolean;
  module?: string;
  register?: string;
  mount?: string;
  description?: string;
}

interface LightCliPolicy {
  routes: Route[];
  kpi: { windowsStartupBudgetMs: number; candidatePerHour: number; topFullLimit: number };
}

export type LightCliRoute = Route['id'];

let policy: LightCliPolicy | null | undefined;
export function cliLightPolicy(): LightCliPolicy | null {
  if (policy !== undefined) return policy;
  try {
    const path = new URL('../../graphs/policies/cli-lazy-import.yaml', import.meta.url);
    policy = Bun.YAML.parse(readFileSync(path, 'utf8')) as LightCliPolicy;
  } catch {
    // An unavailable policy leaves the regular command tree available.
    policy = null;
  }
  return policy;
}
