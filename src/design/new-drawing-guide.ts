import { asksNewDrawing } from '../copilot/entry-draft.js';
import { loadCopilotPolicy } from '../copilot/goal.js';
import { pickedDraft } from './page-drafts.js';

/** A line that asks for a new drawing of a screen: the chat's habit of writing a web page is told off for this turn. null: another line. */
export function newDrawingGuide(line: string): string | null {
  return !pickedDraft(line) && asksNewDrawing(line, loadCopilotPolicy())
    ? 'The person asks for a drawing in Elanous Design. Call the tool `design_change` once with drawing «new» and a short «name» in the person\'s language; it draws from their own sentence, so leave «detail» out. '
      + 'It takes one to three minutes. Do not write HTML, SVG or a picture file, and do not describe a design that was not drawn. Only when that tool is not there, say so in one sentence.'
    : null;
}
