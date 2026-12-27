import words from '../../../../graphs/policies/booth-studio-strings/weave-run.yaml';
import { appPolicy, defineAppCommand } from '../app-bridge.js';

const text = { type: 'string', maxLength: appPolicy.max_text_length } as const;
export const pavilionWeave = defineAppCommand({
  id: 'pavilion.one-run',
  title: { en: words.locales.en['weave-run.command'], ko: words.locales.ko['weave-run.command'] },
  input: {
    type: 'object',
    properties: { brief: text, event: text, dates: text, place: text, booth_no: text, line: text, concept: text, photo: text,
      from: { type: 'string', enum: ['render', 'promo'] } },
    required: ['brief', 'event', 'dates', 'place', 'booth_no', 'line'],
  },
  output: { type: 'object', properties: { ready: { type: 'boolean' } } },
});
