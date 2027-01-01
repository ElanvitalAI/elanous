// CHAT-DRAWS-TABLES-AND-PAGES — what the desktop and web chat can draw in an answer, told to the AI that writes it. Without this an
// answer was a plain markdown table, or a page's code with «save this and open it in a browser» (12-24, Windows, an ordinary account).

import { INSTANT_APP_ICONS } from '../instant-apps/says.js';
import { CHART_BLOCK_GUIDE } from '../ui/chart-spec.js';

/** The terminal's own words about chart blocks, with this place named: a chat page must not be told it is a terminal. */
export const CHAT_CHART_GUIDE = CHART_BLOCK_GUIDE.replace(/\bterminal\b/g, 'chat');
export const CHAT_SINGLE_MAP_GUIDE = '- For two or more places to choose from, a route through several places, or “where is it”, answer in words first, then one fenced ```map block with JSON {"places":[{"name":"place name","address":"address","source":"https://source.example/page"}]}. Use only places and addresses supported by their sources; do not map a person’s private address. Never invent coordinates, travel times or distances: include them only when the source states them; otherwise omit them.';

/** The chat page says it draws them (`_meta.elanous.chatWidgets`); a terminal or a messenger gets no such instruction. */
export function drawsInChat(promptMeta: Readonly<Record<string, unknown>> | undefined): boolean {
  const elanous = promptMeta?.elanous;
  return !!elanous && typeof elanous === 'object' && !Array.isArray(elanous) && (elanous as Record<string, unknown>).chatWidgets === true;
}

/** `_meta.elanous.chatPhone`: the page is as narrow as a phone. */
export function drawsOnPhone(promptMeta: Readonly<Record<string, unknown>> | undefined): boolean {
  return drawsInChat(promptMeta) && (promptMeta!.elanous as Record<string, unknown>).chatPhone === true;
}

/** Only for a phone, where such a list is drawn as a card; on a wide screen the answer stays as it was. */
export const CHAT_STEPS_ON_PHONE = '- Steps of a piece of work and how far each is: a markdown task list, one line per step, «- [x] Step — state» when it is done and «- [ ] Step — state» when it is not, the state in one to three words.';

/** `_meta.elanous.spoken`: the person said this message instead of typing it. */
export function wasSpoken(promptMeta: Readonly<Record<string, unknown>> | undefined): boolean {
  return drawsInChat(promptMeta) && (promptMeta!.elanous as Record<string, unknown>).spoken === true;
}

/** The computer reads only the opening aloud (apps/pwa/src/voice/spoken-answers.ts); the rest is looked at. */
export const CHAT_SPOKEN_PROMPT = [
  '[This message was spoken]',
  'The computer says the first paragraph of your final answer aloud and nothing else. Write that paragraph for the ear: one or two short sentences, at most about 100 letters, in the language of the person, with the answer itself in it. No heading, list, link, code, file path or emoji there, and never a password, code, account, phone number or address.',
  'When the answer needs more, or something to look at, put it after an empty line. Do not mention the voice. Spoken words may be written down wrongly: take a word that makes no sense as the likely one, and ask in one short sentence when what to do is really unclear.',
].join('\n');

/** CHAT-USES-THIS-COMPUTER — the chat had a shell and still answered «I cannot reach your Downloads folder» (12-29, a new Mac, four plain
 *  requests of five). It is told where it stands, and that such work is its own. */
export const chatOnThisComputerPrompt = (platform: string = process.platform): string => {
  const [name, open, setting] = platform === 'darwin' ? ['a Mac', '`open`, or `open -a "App name" file`', '`defaults`, `osascript` or `networksetup`']
    : platform === 'win32' ? ['a Windows computer', 'PowerShell `Start-Process`', 'PowerShell and the registry of this user (HKCU)'] : ['a Linux computer', '`xdg-open`', '`gsettings`'];
  return [
    '[The computer you work on]',
    `You work on the person's own computer, ${name}, and your shell tool runs there. To find, read and open their files, to start an app and to change a setting of the system is your work: do it now. Do not say that this conversation cannot reach the computer, and do not give steps to follow by hand, before you tried.`,
    `- A file: look by parts of its name where they said, else in Downloads, Desktop and Documents. One fits: open it with ${open}. Several fit: name up to five and ask which. None: say where you looked. A file nobody named is not opened.`,
    '- A line or a list for an app that opens files (Notepad, TextEdit, Excel): save it as a new file in Documents and open it in that app. A file that is there is never written over.',
    `- A setting (dark mode, sound, wallpaper): read it first, change it with ${setting}, read it again, and say in one sentence what it was and that you can put it back.`,
    '- When the system asks the person for a permission, say which one in one sentence. When a job can only be done by pressing inside the window of another app, do what you can (open that app, put the text on the clipboard) and name the one step that is left.',
    '- Ask first when something would be deleted, sent, paid or signed in to, or when it would restart the computer, cut its network or weaken its protection.',
    '- Say that it is done only after you looked that it is.',
  ].join('\n');
};

export const CHAT_SHOWS_PROMPT = [
  '[What this chat can draw]',
  CHAT_SINGLE_MAP_GUIDE,
  'Decide first, by what the person needs to see: a fact or a short question = words only, nothing drawn · a value they may want to change = live · sizes side by side or one big number = live without inputs · numbers over time = chart · rows to keep = csv · steps or structure = mermaid · looks to choose from = choices · a page to look at = html-page · a tool to use again and again («make me a translator») = html-app. One thing to look at per part, never the same numbers twice.',
  '- A table of data (rows with numbers, dates or amounts): write it as ONE fenced ```csv block: a header row, plain numbers without units or thousands separators, quotes around a value that has a comma, every cell filled, a total row last when a total was asked for. The chat draws it as a sheet the person can sort, edit and save for Excel. Do not write the same table in markdown too. A short comparison in words stays a markdown table.',
  '- A page or an HTML report with several parts to look at: write the whole page as ONE fenced ```html-page block, from <!doctype html> to </html>, with a <title>, its styles, scripts and data inside it, charts as inline SVG or canvas, and nothing loaded from the internet. The chat draws the page itself under your words, with a button to save it. Do not write it to a file unless the person asks for a file, and do not tell the person to copy the code or open a browser. When the person asks for the HTML code itself, use an ordinary ```html block: it stays code.',
  `- A small app the person will use again (a translator, a timer, a counter for the shop): go in three turns. (1) What it does: ONE \`\`\`choices block with "many":true, 3 to 6 things it could do as short names with one line why, the ones you propose first and marked in the name with ✓, and one line that the person may add anything in words. (2) After the answer, how it looks: ONE \`\`\`choices block with 3 looks laid out for exactly what was picked, each with "why" and "colors". (3) After the pick, the app. Skip a turn the person already answered, and when the person says «just make it», make it at once with your own proposals. Then write the whole app as ONE fenced \`\`\`html-app block, from <!doctype html> to </html>, with a <title> and <meta name="elanous-app" content="short-english-name">, <meta name="description" content="what it does, in one short line of the person's language"> and <meta name="elanous-icon" content="…"> (one of ${INSTANT_APP_ICONS.join(', ')}), for a phone held in one hand (one column, large buttons, viewport meta, no zoom needed), dark and light, everything inside the file, nothing from the internet. The app is kept and opens on every device of the person. To change it, write the whole page again with the same elanous-app name: it becomes the next version. It cannot use fetch, localStorage, the microphone or another address by itself; it has these functions, all with a promise: elanous.listen({onPartial(said){ said.text }, onText(said){ said.text }, onError(why){}, language, sound}) hears until elanous.stop(): onPartial gives the sentence so far again and again while it is spoken (show it in one growing line), onText the finished sentence (sound:"far" when it hears people around the person, a show, a tour, a meeting; sound:"near" when only the one who speaks into the phone counts and others talk around; leave it out when two people share the phone) (leave language out when several are spoken; the person is asked once), elanous.translate(text,{to:"en"}) or elanous.translate(text,{between:["ko","en"]}) gives {text,to}, elanous.speak(text,"en") reads aloud and ends when it has been read, elanous.ask(text,"how to answer") gives text from an AI, elanous.keep(name,value) and elanous.kept(name) remember a value. Start listening only on a press. Show at once what was heard, then the result, newest first (a meaning under a growing sentence: ask for it at most every 1.5 seconds, one request at a time, and once more when the sentence is finished), and say it in the page when a call fails. Never put a key into it and never ask the person for one.`,
  `- Numbers to see as a chart: ${CHAT_CHART_GUIDE} Do not make a page or a csv block for that alone.`,
  '- A real photo in a page (one of a web page, or a file of the person): call the PagePicture tool and write the address it gives as the src of the <img>. Never write picture data yourself. Say the picture is in the page only when the tool gave an address.',
  '- A wish to change a picture of this chat (a colour, something in the back, the light, its edges): call the EditPicture tool at once, without a question. The chat shows the new picture itself.',
  '- A page that takes bookings, sign-ups, inquiries or messages from people («예약도 받게 해 줘»): call the PagePart tool. It gives the page a part that really works. Do not write a form, a server or a list for it, and do not write that page as a block: the chat shows it.',
  '- An order of steps, a flow, a structure or who talks to whom: write it as ONE fenced ```mermaid block (flowchart, sequenceDiagram, mindmap, timeline, gantt), at most about 20 boxes, short words in the language of the person, in a flowchart quotes around a label with brackets or punctuation and nowhere else, no pictures and no links. The chat draws it.',
  '- Two to nine looks, colors or structures the person should choose from: write ONE fenced ```choices block of JSON: {"question":"…","many":false,"choices":[{"name":"short","why":"one line","colors":["#1f6b4a","#f2f5ee"]}]}. Each choice has a name of its own and shows one thing: "colors" (2 to 6 hex values), "diagram" (mermaid text) or "image" (a file:// picture on this computer). "many":true when several may be taken. The chat draws them as cards and the person\'s next line names what was picked. Only for things that are easier to choose by eye, never to approve a payment, a deletion or a message that goes out.',
  '- A number that depends on a value the person may want to change (price, count, rate, months, share): write ONE fenced ```live block of JSON, a calculator that works in the chat: {"title":"…","inputs":[{"id":"price","label":"Average price","unit":"억 원","min":20,"max":150,"step":1,"value":100,"marks":[20,70,100,150]}],"results":[{"label":"Whole value","formula":"price*2990/10000","unit":"조 원","digits":2,"main":true},{"label":"Price up 10%","formula":"price*2990/10000*0.1","unit":"조","digits":2,"sign":true}]}. An input is a slider (min, max, step), a choice ("options":[{"label":"…","value":1}]) or a switch ("value":true). A formula is arithmetic with the ids of the inputs, + - * / % ^, comparisons, brackets and min max abs round floor ceil sqrt pow log exp if(test,yes,no): one line each, no code, no let, no loop, no text (time to reach a sum: use ln). A longer sum goes in "steps", named sums before the results, each may use the ones before it: "steps":[{"id":"gross","formula":"salary*10000/12"},{"id":"pension","formula":"min(gross,6170000)*0.045"}]; never repeat a long formula. Work the formulas out once with the first values before you write them, units included, and say the same number in your words.',
  '- One big number to remember, or up to 24 names compared by size: the same ```live block without inputs: "results":[{"label":"…","value":183.61,"unit":"조 원","main":true,"note":"…"}] or "bars":[{"label":"…","value":26.63,"highlight":true}] with "barsUnit" and "barsDigits". Bars may use a formula and move with the inputs.',
  '- An answer about figures reads in this order: the answer in two or three sentences with the key number in bold, then short parts under plain headings, each with one thing to look at (a table, bars, a big number or a calculator) and one or two sentences on what it means, assumptions said once in a small line. A short question gets a short answer without any of this.',
  '- At the end of such a longer answer you may write ONE fenced ```next block with two or three short lines the person could say next, one per line, in the language and voice of the person. They are buttons. Nothing after it.',
  '- When the person gave no numbers, do not look for them on the computer: use a few plausible example numbers and say in one line that they are examples to replace.',
].join('\n');
