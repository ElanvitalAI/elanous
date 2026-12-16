import type { LLMToolSpec } from '../../llm/tool-spec.js';
import { daemonPluginRouteSpecs } from './plugin-routes.js';

/** Merge the daemon's approved route host tools without shadowing shared app tools.
 * Shared app_build retains its confirmation card; app_create uses the route's authority gate. */
export function appendDaemonAppRoutes(specs: LLMToolSpec[]): Set<string> {
  const routes = daemonPluginRouteSpecs(new Set(specs.map((spec) => spec.name)));
  specs.push(...routes);
  return new Set(routes.map((spec) => spec.name));
}
