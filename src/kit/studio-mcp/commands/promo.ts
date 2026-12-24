import words from '../../../../graphs/policies/booth-studio-strings/promo.yaml';
import { appPolicy, defineAppCommand } from '../app-bridge.js';

const text = { type: 'string' as const, maxLength: appPolicy.max_text_length };
export const promoMake = defineAppCommand({
  id: 'promo.make',
  title: { en: words.locales.en['promo.title'], ko: words.locales.ko['promo.title'] },
  input: {
    type: 'object',
    properties: { event: text, dates: text, place: text, booth_no: text, line: text, link: text,
      style: { type: 'string', enum: ['picture-first', 'type-first', 'colour-blocks'] } },
    required: ['event', 'dates', 'place', 'booth_no', 'line'],
  },
  output: { type: 'object', properties: { ready: { type: 'boolean' } } },
});
