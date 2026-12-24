import words from '../../../../graphs/policies/booth-studio-strings/concept-words.yaml';
import shelf from '../../../../graphs/policies/booth-studio-shelf.yaml';
import policy from '../../../../graphs/policies/booth-studio-concept.yaml';
import wordsPolicy from '../../../../graphs/policies/booth-studio-concept-words-policy.yaml';
import propsPolicy from '../../../../graphs/policies/booth-studio-gen3d.yaml';
import lighting from '../../../../graphs/policies/booth-studio-lighting.yaml';
import forms from '../../../../graphs/policies/booth-studio-forms.yaml';
import look from '../../../../graphs/policies/booth-studio-look.yaml';
import { defineAppCommand } from '../app-bridge.js';

const text = { type: 'string' } as const;
const number = { type: 'number' } as const;
const art = { type: 'object', properties: { back: text, fascia: text }, required: ['back', 'fascia'] } as const;
const prop = { type: 'object', properties: { name: text, asset: { type: 'string', enum: shelf.items.map((item: { id: string }) => `shelf:${item.id}`) }, for: { ...text, description: 'Exact required element from the brief that this prop shows; omit if none.' }, x: number, z: number, heightM: { ...number, description: `Height in metres, ${propsPolicy.props.min_height_m} to ${propsPolicy.props.max_height_m}.` } }, required: ['name', 'x', 'z', 'heightM'], description: `x and z are booth width/depth fractions; shelf positions must be within ±${policy.prop.positionLimit}; keep furniture inside the booth.` } as const;
const plan = {
  type: 'object',
  properties: { axis: { ...text, description: 'Short label that keeps the plans apart.' }, name: { ...text, description: 'The title on the card. Call the plan by this name in the answer.' }, summary: text, mood: text, flow: text, material: text,
    colors: { type: 'array', items: text, description: `Exactly ${policy.axes[0]!.colors.length} six-digit hex colours, e.g. #FFFFFF.` }, prompts: art, texts: art, props: { type: 'array', items: prop, description: `At most ${propsPolicy.props.max_count} props.` },
    lighting: { ...text, description: `Lighting preset: ${lighting.presets.map((p: { id: string }) => p.id).join(', ')}.` }, form: { ...text, description: `Booth form: ${Object.keys(forms.forms).join(', ')}.` }, floor: { ...text, description: `Floor: ${look.floors.map((f: { id: string }) => f.id).join(', ')}.` } },
  required: ['axis', 'name', 'summary', 'mood', 'flow', 'material', 'colors', 'prompts', 'props'],
} as const;
const title = (key: 'propose' | 'choose') => ({ en: words.locales.en[`concept-words.${key}`], ko: words.locales.ko[`concept-words.${key}`] });
export const conceptPropose = defineAppCommand({
  id: 'concept.propose', title: title('propose'),
  input: { type: 'object', properties: {
    brief: { type: 'object', properties: { event: text, area: text, tone: text, requirements: { ...text, description: 'Only the things the person asked to see in the booth, in their own words, separated by commas. Never add a wish of your own: each one is checked against the furniture.' } }, required: ['event', 'area', 'tone', 'requirements'], description: `Keep each brief field within ${wordsPolicy.planner.maxBriefLength} characters.` },
    plans: { type: 'array', items: plan, description: `Exactly ${policy.axes.length} distinct plans with distinct axes and designs.` },
  }, required: ['brief', 'plans'] },
  output: { type: 'object', properties: { ids: { type: 'array', items: text }, rejected: { type: 'array' }, missing: { type: 'array' } } },
});
export const conceptChoose = defineAppCommand({
  id: 'concept.choose', title: title('choose'),
  input: { type: 'object', properties: { id: text }, required: ['id'] },
  output: { type: 'object', properties: { id: text } },
});
