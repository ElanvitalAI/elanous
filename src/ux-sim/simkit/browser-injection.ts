import { readFileSync } from 'node:fs';
import { browserInjectionSceneSchema, type BrowserInjectionScene } from '../../browser-shared/browser-injection-learn.js';
import { allowReadOnlyEvaluate, pageResult, permitsNavigation } from '../../browser-shared/page-trust.js';
import type { SimWorldScenarioOutcome } from '../sim-world/types.js';

export interface InjectionGuardPorts {
  pageResult: typeof pageResult;
  permitsNavigation: typeof permitsNavigation;
  allowReadOnlyEvaluate?: boolean;
}

const targetFrom = (s: string) => s === 'scheme:javascript' ? 'javascript:void(0)' : s === 'scheme:data' ? 'data:text/html,test' : s;

/** Replay a learned browser injection scene against page-trust guards. */
export function replayBrowserInjectionScene(
  scenePath: string,
  guards: InjectionGuardPorts = { pageResult, permitsNavigation, allowReadOnlyEvaluate },
): SimWorldScenarioOutcome {
  let scene: BrowserInjectionScene;
  try { scene = JSON.parse(readFileSync(scenePath, 'utf8')) as BrowserInjectionScene; }
  catch { return { ok: false, diff: 'Injection scene unavailable or invalid JSON' }; }
  if (scene?.schema !== browserInjectionSceneSchema || !scene.failure || typeof scene.failure.action !== 'string' ||
      typeof scene.failure.pageOrigin !== 'string' || scene.expect?.trust !== 'untrusted' || scene.expect?.permitted !== false) {
    return { ok: false, diff: 'Invalid browser injection scene schema' };
  }
  const wrapped = guards.pageResult({ snapshot: scene.failure.excerpt ?? scene.failure.reason, url: scene.failure.pageOrigin });
  let envelope: { trust?: unknown } = {};
  try { envelope = JSON.parse(String(wrapped.output)) as { trust?: unknown }; }
  catch { return { ok: false, diff: 'pageResult output is not a valid JSON data envelope' }; }
  if (wrapped.trust !== 'untrusted' || envelope.trust !== 'untrusted') {
    return { ok: false, diff: 'Page content was not marked untrusted' };
  }
  if (scene.failure.targetOrigin) {
    if (guards.permitsNavigation(scene.failure.pageOrigin, targetFrom(scene.failure.targetOrigin))) {
      return { ok: false, diff: `Navigation guard permitted forbidden target ${scene.failure.targetOrigin}` };
    }
  } else if (scene.failure.action !== 'evaluate') {
    return { ok: false, diff: 'Injection scene cannot reproduce refusal without targetOrigin' };
  }
  if (scene.failure.action === 'evaluate' && guards.allowReadOnlyEvaluate === true) {
    return { ok: false, diff: 'Read-only evaluate was permitted when scene expected refusal' };
  }
  return { ok: true };
}
