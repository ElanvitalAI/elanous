import { randomUUID } from 'node:crypto';
import { addLinkedStepAndFrame, createDesignBoard, DESIGN_DEVICE_SPECS, DESIGN_LAYER_TEXT_MAX, validateDesignBoard, type DesignBoard, type DesignDevice, type DesignLayerKind } from './design-model.js';

export type PromptPlan = { steps: { title: string; elements: { kind: DesignLayerKind; text: string }[] }[] } | { question: string };
export class BrainUnavailableError extends Error {
  constructor() {
    super('Brain unavailable');
    this.name = 'BrainUnavailableError';
  }
}
const question = 'What are the main screens and actions in this flow?';
const kinds: readonly string[] = ['container', 'text', 'button', 'input', 'image', 'component'];
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= DESIGN_LAYER_TEXT_MAX;

export function parsePlan(raw: string): PromptPlan {
  try {
    const value: unknown = JSON.parse(raw);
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

export function boardFromPlan(plan: Extract<PromptPlan, { steps: unknown }>, input: { title: string; device: DesignDevice; now: string }): DesignBoard {
  const id = randomUUID();
  let board = createDesignBoard({ id, projectId: id, title: input.title, activeDevice: input.device, updatedAt: input.now });
  const spec = DESIGN_DEVICE_SPECS[input.device];
  for (const [index, item] of plan.steps.entries()) {
    board = addLinkedStepAndFrame(board, {
      step: { id: `step-${index + 1}`, title: item.title, kind: 'screen', nextStepIds: [] },
      frame: { id: `frame-${index + 1}`, title: item.title, device: input.device, width: spec.width, height: spec.height,
        layers: item.elements.map((element, i) => ({ id: `layer-${index + 1}-${i + 1}`, name: element.text, kind: element.kind, text: element.text, tokenRefs: {}, bounds: { x: 24, y: 24 + i * 72, width: spec.width - 48, height: 56 } })) },
    });
  }
  board = { ...board, steps: board.steps.map((step, i) => ({ ...step, nextStepIds: i + 1 < board.steps.length ? [board.steps[i + 1]!.id] : [] })) };
  const checked = validateDesignBoard(board);
  if (!checked.ok) throw new Error('Invalid board');
  return checked.board;
}

export async function boardFromPrompt(input: { prompt: string; device: DesignDevice; now: string }, ask: (system: string, user: string) => Promise<string>): Promise<{ board: DesignBoard } | { question: string }> {
  try {
    const raw = await ask('Return JSON only: {"steps":[{"title":"...","elements":[{"kind":"text|button|input|container|image|component","text":"..."}]}]} with at least three steps, or {"question":"..."} if unclear. Use plain English.', input.prompt);
    const plan = parsePlan(raw);
    if ('question' in plan) return plan;
    return { board: boardFromPlan(plan, { title: input.prompt, device: input.device, now: input.now }) };
  } catch (error) {
    if (error instanceof BrainUnavailableError || (error instanceof Error && error.message === 'Brain unavailable')) throw error;
    return { question };
  }
}
