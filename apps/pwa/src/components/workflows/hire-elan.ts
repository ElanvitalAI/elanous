// CANVAS-HIRE-ELAN (0.4.12 · WORKFLOW-CANVAS §6 · WEAVE-DYNAMIC-ELAN §1 ⓐⓑ) — the hire wizard's model (no DOM).
// Card «+ 엘란» walks six steps: ① name · title · one-line soul ② computer (Auto | a host-registry role) ③ brain (Auto |
// the person's pick · effort) ④ browser (none | machine = the app's own tab | human = the person's shared tab)
// ⑤ skills ⑥ KPI (optional) → agent.yaml v3 diff preview → [고용] when the server's five checks pass.
// The writer is shared with WEAVE-PROMOTE-TO-ELAN (src/loop-agent/v3/agent-draft.ts) — one draft format, one lint.
// Every default is Auto = the key is left out; this file holds no host name and no model id.
import {
  draftElanBundle, hireGraphYaml, validDraftId,
  type BodyChoice, type BrainChoice, type BrowserChoice, type ElanDraftBundle, type ElanDraftInput, type ElanTemplateSource, type HirePlacement, type KpiChoice,
} from '../../../../../src/loop-agent/v3/agent-draft';

export type HireStep = 'identity' | 'computer' | 'brain' | 'browser' | 'skills' | 'kpi' | 'preview';
export const HIRE_STEPS: readonly HireStep[] = ['identity', 'computer', 'brain', 'browser', 'skills', 'kpi', 'preview'];

export interface HireWizardState {
  readonly step: HireStep;
  readonly id: string;
  readonly title: string;
  readonly soul: string;
  readonly goal: string;
  readonly body: BodyChoice;
  readonly brain: BrainChoice;
  readonly browser: BrowserChoice;
  readonly skills: readonly string[];
  readonly kpi: KpiChoice | null;
  /** «노드로 고용»(ⓑ) / «감독으로 고용»(ⓐ) / 템플릿만(no weave edit). */
  readonly placement: HirePlacement | null;
}

export function hireWizardDefaults(): HireWizardState {
  return { step: 'identity', id: '', title: '', soul: '', goal: '', body: 'auto', brain: 'auto', browser: 'none', skills: [], kpi: null, placement: null };
}

/** What blocks leaving a step (shown under it) — the server checks run only at the preview. */
export function stepIssues(state: HireWizardState, step: HireStep = state.step): string[] {
  const out: string[] = [];
  if (step === 'identity') {
    if (!validDraftId(state.id)) out.push('id 는 영문 소문자·숫자·- (첫 글자 영문)');
    if (!state.title.trim()) out.push('직함을 적어 주세요');
    if (!state.soul.trim()) out.push('영혼 한 줄을 적어 주세요');
  }
  if (step === 'computer' && state.body !== 'auto' && !state.body.role) out.push('역할을 고르거나 Auto');
  if (step === 'brain' && state.brain !== 'auto' && !state.brain.model && !state.brain.effort) out.push('모델·effort 중 하나를 고르거나 Auto');
  if (step === 'kpi' && state.kpi && (!/^[a-z][a-z0-9_]*$/u.test(state.kpi.name) || !Number.isFinite(state.kpi.target))) out.push('KPI 이름(snake_case)과 숫자 목표');
  return out;
}

export function nextStep(state: HireWizardState): HireWizardState {
  if (stepIssues(state).length) return state;
  const i = HIRE_STEPS.indexOf(state.step);
  return { ...state, step: HIRE_STEPS[Math.min(i + 1, HIRE_STEPS.length - 1)]! };
}

export function wizardDraftInput(state: HireWizardState): ElanDraftInput {
  return {
    id: state.id.trim(), title: state.title.trim(), soul: state.soul.trim(),
    ...(state.goal.trim() ? { goal: state.goal.trim() } : {}),
    body: state.body, brain: state.brain, browser: state.browser,
    skills: state.skills.map((s) => s.trim()).filter(Boolean),
    ...(state.kpi ? { kpi: state.kpi } : {}),
  };
}

export interface HirePreview {
  readonly bundle: ElanDraftBundle;
  /** The edited weave when hired as a node or a supervisor (applied through CANVAS-EDIT-DIFF with the bundle). */
  readonly graph: { readonly baseYaml: string; readonly nextYaml: string } | null;
}

/** The preview the [고용] button sends to the server's five checks: agent.yaml diff ⊕ (optional) weave diff, one bundle. */
export function hirePreview(state: HireWizardState, template: ElanTemplateSource, weaveYaml?: string): HirePreview {
  const input = wizardDraftInput(state);
  if (state.placement && weaveYaml === undefined) throw new Error('노드·감독으로 고용하려면 위브가 필요합니다');
  const bundle = draftElanBundle(input, template);
  const graph = state.placement && weaveYaml !== undefined
    ? { baseYaml: weaveYaml, nextYaml: hireGraphYaml(weaveYaml, input.id, state.placement) }
    : null;
  return { bundle, graph };
}
