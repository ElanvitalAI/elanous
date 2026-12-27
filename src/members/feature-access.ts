// The same table and answers as feature-access-rules.ts, with the plan saved on this computer. Web pages import the rules file.
import { mayUseFeature as decide, type FeatureDecision, type FeatureViewer } from './feature-access-rules.js';
import { planOnThisComputer } from './studio-access.js';

export * from './feature-access-rules.js';

export function mayUseFeature(id: string, who: FeatureViewer = {}): FeatureDecision {
  return decide(id, { ...who, plan: who.plan ?? planOnThisComputer });
}
