import forms from '../../../../graphs/policies/booth-studio-forms.yaml';
import lighting from '../../../../graphs/policies/booth-studio-lighting.yaml';
import look from '../../../../graphs/policies/booth-studio-look.yaml';
import { appPolicy, defineAppCommand } from '../app-bridge.js';

const ids = (items: readonly { id: string }[]): string => items.map(item => item.id).join(', ');

export const boothEdit = defineAppCommand({
  id: 'booth.edit',
  title: appPolicy.titles.edit,
  input: { type: 'object', required: ['steps'], properties: {
    steps: { type: 'array', minItems: 1, maxItems: appPolicy.edit_max_steps, items: { type: 'object', additionalProperties: true, properties: {
      type: { type: 'string', enum: ['size', 'form', 'counter', 'floor', 'wall', 'surroundings', 'light', 'view', 'move', 'turn', 'height', 'remove', 'text', 'clear', 'undo', 'redo'] },
      width_m: { type: 'number', description: 'For the step size: what is left out stays as it is.' }, depth_m: { type: 'number' }, height_m: { type: 'number' }, preset: { type: 'string', description: `For the step light: ${ids(lighting.presets)}.` },
      form: { type: 'string', enum: Object.keys(forms.forms), description: 'For the step form: row = one open side, corner = two, end = three, island = four and no walls.' },
      standing: { type: 'boolean', description: 'For the step counter: false takes the reception counter out, true puts it back.' },
      finish: { type: 'string', description: `For the step floor: ${ids(look.floors)}. For the step wall: ${ids(look.walls)}.` },
      place: { type: 'string', enum: look.surroundings, description: 'For the step surroundings: what stands around the booth.' },
      view: { type: 'string', enum: ['corner', 'front', 'top'] }, prop: { type: 'string', description: 'The id of a thing in booth.state.' }, wall: { type: 'string', enum: appPolicy.walls },
      x_m: { type: 'number' }, z_m: { type: 'number' }, degrees: { type: 'number' }, panel: { type: 'string', enum: appPolicy.panels, description: appPolicy.panel_words },
      text: { type: 'string', maxLength: appPolicy.max_text_length }, steps: { type: 'number' },
    } } },
  } },
  output: { type: 'object' },
});
