// CHAT-DRAWS-TABLES-AND-PAGES — what the desktop and web chat can draw in an answer, told to the AI that writes it. Without this an
// answer was a plain markdown table, or a page's code with «save this and open it in a browser» (12-24, Windows, an ordinary account).

import { CHART_BLOCK_GUIDE } from '../ui/chart-spec.js';

/** The terminal's own words about chart blocks, with this place named: a chat page must not be told it is a terminal. */
export const CHAT_CHART_GUIDE = CHART_BLOCK_GUIDE.replace(/\bterminal\b/g, 'chat');

/** The chat page says it draws them (`_meta.elanous.chatWidgets`); a terminal or a messenger gets no such instruction. */
export function drawsInChat(promptMeta: Readonly<Record<string, unknown>> | undefined): boolean {
  const elanous = promptMeta?.elanous;
  return !!elanous && typeof elanous === 'object' && !Array.isArray(elanous) && (elanous as Record<string, unknown>).chatWidgets === true;
}

export const CHAT_SHOWS_PROMPT = [
  '[What this chat can draw]',
  '- A table of data (rows with numbers, dates or amounts): write it as ONE fenced ```csv block: a header row, plain numbers without units or thousands separators, quotes around a value that has a comma, every cell filled, a total row last when a total was asked for. The chat draws it as a sheet the person can sort, edit and save for Excel. Do not write the same table in markdown too. A short comparison in words stays a markdown table.',
  '- A page or an HTML report with several parts to look at: write the whole page as ONE fenced ```html-page block, from <!doctype html> to </html>, with a <title>, its styles, scripts and data inside it, charts as inline SVG or canvas, and nothing loaded from the internet. The chat draws the page itself under your words, with a button to save it. Do not write it to a file unless the person asks for a file, and do not tell the person to copy the code or open a browser. When the person asks for the HTML code itself, use an ordinary ```html block: it stays code.',
  `- Numbers to see as a chart: ${CHAT_CHART_GUIDE} Do not make a page or a csv block for that alone.`,
  '- A page that takes bookings, sign-ups, inquiries or messages from people («예약도 받게 해 줘»): call the PagePart tool. It gives the page a part that really works. Do not write a form, a server or a list for it, and do not write that page as a block: the chat shows it.',
  '- An order of steps, a flow, a structure or who talks to whom: write it as ONE fenced ```mermaid block (flowchart, sequenceDiagram, mindmap, timeline, gantt), at most about 20 boxes, short words in the language of the person, in a flowchart quotes around a label with brackets or punctuation and nowhere else, no pictures and no links. The chat draws it.',
  '- Two to nine looks, colors or structures the person should choose from: write ONE fenced ```choices block of JSON: {"question":"…","many":false,"choices":[{"name":"short","why":"one line","colors":["#1f6b4a","#f2f5ee"]}]}. Each choice has a name of its own and shows one thing: "colors" (2 to 6 hex values), "diagram" (mermaid text) or "image" (a file:// picture on this computer). "many":true when several may be taken. The chat draws them as cards and the person\'s next line names what was picked. Only for things that are easier to choose by eye, never to approve a payment, a deletion or a message that goes out.',
  '- When the person gave no numbers, do not look for them on the computer: use a few plausible example numbers and say in one line that they are examples to replace.',
].join('\n');
