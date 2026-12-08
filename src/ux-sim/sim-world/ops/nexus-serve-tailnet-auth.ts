// NEXUS-SERVE-TAILNET-AUTH — Nexus Serve verifies tailnet identity and per-route grants.
// Done-when: (1) a missing or client-forged identity is denied on /hq/q and the admin routes; (2) a verified login without a grant
// for that route and method is denied; (3) a granted login keeps its permitted route and method. The run drives the real
// startNexusHttpServer + startTailnetAccess path over a private unix socket — the same scene the machine-infra world carries.
import { simWorldScenarios as tailnetAuthScenes } from '../machine-infra/nexus-serve-tailnet-auth.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = tailnetAuthScenes;
