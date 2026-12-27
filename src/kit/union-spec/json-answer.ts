/**
 * The JSON object of a body's answer. Bodies are language models: they often put it in a code fence or after a sentence, and that must
 * not end the work of the others. Throws when there is no object, as JSON.parse does.
 */
export function jsonAnswer(output: string): unknown {
  const text = output.trim();
  try { return JSON.parse(text); } catch { /* fenced or with words around it: cut the object out below */ }
  return JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
}
