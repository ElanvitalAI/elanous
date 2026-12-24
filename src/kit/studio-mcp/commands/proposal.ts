import pack from '../../../../graphs/policies/booth-studio-proposal.yaml';
import { defineAppCommand } from '../app-bridge.js';

export const proposalMake = defineAppCommand({
  id: 'proposal.make',
  title: { en: 'Make a booth proposal PDF', ko: '부스 제안서 PDF 만들기' },
  input: { type: 'object', required: ['title', 'client', 'language'], properties: {
    title: { type: 'string', maxLength: pack.title_max_length }, client: { type: 'string', maxLength: pack.client_max_length },
    language: { type: 'string', enum: ['en', 'ko'] },
  } },
  output: { type: 'object', required: ['pdf_path'], properties: { pdf_path: { type: 'string' } } },
});
