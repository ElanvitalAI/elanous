import words from '../../../../graphs/policies/booth-studio-strings/project.yaml';
import { defineAppCommand } from '../app-bridge.js';

const title = (key: 'project.commandOpen' | 'project.commandList' | 'project.commandSave') => ({ en: words.locales.en[key], ko: words.locales.ko[key] });
const result = { type: 'object', properties: {} };
export const projectOpen = defineAppCommand({ id: 'project.open', title: title('project.commandOpen'), input: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] }, output: result });
export const projectList = defineAppCommand({ id: 'project.list', title: title('project.commandList'), input: { type: 'object', properties: {} }, output: result });
export const projectSave = defineAppCommand({ id: 'project.save', title: title('project.commandSave'), input: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] }, output: result });
