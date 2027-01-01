import { randomUUID } from 'node:crypto';
import { addLinkedStepAndFrame, createDesignBoard, DESIGN_DEVICE_SPECS, DESIGN_LAYER_TEXT_MAX, validateDesignBoard, type DesignBoard, type DesignDevice, type DesignLayerKind } from './design-model.js';
import { answerJson } from './propose-edit.js';
import { themeRefsFor } from './theme-refs.js';
import { checkStyleKitPaidRun, CostApprovalRequiredError, styleTokensForUse, type StyleKitCostEstimate, type StyleKitUse } from './style-kit-by-use.js';
import { confirmedStyleGuide } from './style-guide-store.js';
import { resolveUseKit } from '../../apps/desktop/src/booth-studio/brand-kit.js';

export class StyleGuideUnavailableError extends Error {
  constructor() { super('Style guide unavailable'); this.name = 'StyleGuideUnavailableError'; }
}

export type PromptPlan = { steps: { title: string; elements: { kind: DesignLayerKind; text: string }[] }[] } | { question: string };
export class BrainUnavailableError extends Error {
  constructor() {
    super('Brain unavailable');
    this.name = 'BrainUnavailableError';
  }
}
const question = 'What are the main screens and actions in this flow?';
const questionKo = '어떤 화면들이 있고, 각 화면에서 무엇을 하나요?';
const kinds: readonly string[] = ['container', 'text', 'button', 'input', 'image', 'component'];
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= DESIGN_LAYER_TEXT_MAX;

export function parsePlan(raw: string): PromptPlan {
  try {
    const value: unknown = answerJson(raw);
    if (!object(value)) return { question };
    if (text(value.question)) return { question: value.question.trim() };
    if (!Array.isArray(value.steps) || value.steps.length < 3 || value.steps.length > 20) return { question };
    const steps: Extract<PromptPlan, { steps: unknown }>['steps'] = [];
    for (const step of value.steps) {
      if (!object(step) || !text(step.title) || !Array.isArray(step.elements) || step.elements.length === 0 || step.elements.length > 10) return { question };
      const elements: { kind: DesignLayerKind; text: string }[] = [];
      for (const element of step.elements) {
        if (!object(element) || !text(element.text) || typeof element.kind !== 'string' || !kinds.includes(element.kind)) return { question };
        elements.push({ kind: element.kind as DesignLayerKind, text: element.text.trim() });
      }
      steps.push({ title: step.title.trim(), elements });
    }
    return { steps };
  } catch { return { question }; }
}

export function boardFromPlan(plan: Extract<PromptPlan, { steps: unknown }>, input: { title: string; device: DesignDevice; now: string; use?: StyleKitUse }): DesignBoard {
  const id = randomUUID();
  let board = createDesignBoard({ id, projectId: id, title: input.title, activeDevice: input.device, updatedAt: input.now, ...(input.use ? { themeTokens: styleTokensForUse(input.use) } : {}) });
  const spec = DESIGN_DEVICE_SPECS[input.device];
  for (const [index, item] of plan.steps.entries()) {
    board = addLinkedStepAndFrame(board, {
      step: { id: `step-${index + 1}`, title: item.title, kind: 'screen', nextStepIds: [] },
      frame: { id: `frame-${index + 1}`, title: item.title, device: input.device, width: spec.width, height: spec.height,
        layers: item.elements.map((element, i) => ({ id: `layer-${index + 1}-${i + 1}`, name: element.text, kind: element.kind, text: element.text, tokenRefs: themeRefsFor(element.kind), bounds: { x: 24, y: 24 + i * 72, width: spec.width - 48, height: 56 } })) },
    });
  }
  board = { ...board, steps: board.steps.map((step, i) => ({ ...step, nextStepIds: i + 1 < board.steps.length ? [board.steps[i + 1]!.id] : [] })) };
  const checked = validateDesignBoard(board);
  if (!checked.ok) throw new Error('Invalid board');
  return checked.board;
}

export async function boardFromPrompt(input: {
  prompt: string;
  device: DesignDevice;
  now: string;
  use?: StyleKitUse;
  styleGuide?: { root: string; use: string; hash: string };
  costLimitUsd?: number;
  costApproved?: boolean;
  unitCostUsd?: number;
  variants?: number;
  onCostEstimate?: (estimate: StyleKitCostEstimate) => void;
}, ask: (system: string, user: string) => Promise<string>): Promise<{ board: DesignBoard } | { question: string }> {
  const sharedKit = input.use ? resolveUseKit({ use: input.use, repoRoot: input.styleGuide?.root }) : null;
  let guide: string | null = null;
  if (input.styleGuide) {
    try { guide = confirmedStyleGuide(input.styleGuide.root, input.styleGuide.use, input.styleGuide.hash); }
    catch { throw new StyleGuideUnavailableError(); }
  }
  const gate = checkStyleKitPaidRun({
    use: input.use,
    kind: 'board',
    variants: input.variants,
    unitCostUsd: input.unitCostUsd,
    limitUsd: input.costLimitUsd,
    approved: input.costApproved,
  });
  if (gate.estimate) input.onCostEstimate?.(gate.estimate);
  if (!gate.allowed) throw new CostApprovalRequiredError(gate);
  let raw: string;
  // A call that failed is «no AI», never a question: the person would answer a question nobody asked.
  try {
    const system = 'Return JSON only: {"steps":[{"title":"...","elements":[{"kind":"text|button|input|container|image|component","text":"..."}]}]} with at least three steps, or {"question":"..."} if unclear. Write every title, text and question in the language of the request, in plain words.';
    raw = await ask(guide === null ? system : `${system}\nConfirmed style guide:\n${guide}`, input.prompt);
  } catch { throw new BrainUnavailableError(); }
  const ownQuestion = /[\uac00-\ud7a3]/u.test(input.prompt) ? questionKo : question;
  const plan = parsePlan(raw);
  if ('question' in plan) return plan.question === question ? { question: ownQuestion } : plan;
  try {
    const board = boardFromPlan(plan, { title: input.prompt, device: input.device, now: input.now, ...(input.use ? { use: input.use } : {}) });
    return { board: sharedKit ? { ...board, themeTokens: sharedKit.tokens } : board };
  } catch { return { question: ownQuestion }; }
}
