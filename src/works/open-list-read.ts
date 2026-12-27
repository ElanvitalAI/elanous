// APP-LIST-IS-LOCKED — the same question answered from the source alone, for computers where a made app cannot be started without
// a way out (Windows, Linux). It names an address only when the code hands over what visitors left and nothing asks for a password;
// whatever it does not follow is left to «could not check».

const PERSON = /이름|성함|전화|연락처|이메일|name|phone|tel\b|mobile|contact|e-?mail/i;
/** Anything that may be a lock. One such word outside the routes, and the code alone does not settle it. */
const LOCK = /pass(?:w|code|phrase|key)|비밀번호|암호|\bpin\b|token|authoriz|authentic|\bauth|\b40[13]\b|cookie|session|secret|admin_?key|api-?key|\bkey\b|env\w*\W+\w*(?:PASS|ADMIN|AUTH|PIN)|log-?in|sign-?in|owner/i;
/** The answer depends on what the visitor says about himself: «my booking». */
const ASKED = /(?:query|searchParams|args|params)\b[\s\S]{0,40}?(?:phone|tel|mail|name|who|\bid\b|code|contact|key)/i;
const WORD = '[A-Za-z_$][\\w$]*';
const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const bare = (path: string, text: string): string => (path.endsWith('.py')
  ? text.replace(/(^|\s)#[^\n]*/g, '$1')
  : text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[\s;{}])\/\/[^\n]*/g, '$1'));

/** From the first opening bracket at or after `from` to the one that closes it. */
function balanced(text: string, from: number, open: '{' | '(' = '{'): number {
  const close = open === '{' ? '}' : ')';
  let depth = 0;
  for (let i = from; i < text.length; i += 1) {
    if (text[i] === open) depth += 1;
    else if (text[i] === close && (depth -= 1) <= 0) return i + 1;
  }
  return text.length;
}

interface Route { readonly methods: readonly string[]; readonly path: string; readonly from: number; readonly to: number }

function routesOf(file: string, text: string): Route[] {
  const out: Route[] = [];
  if (file.endsWith('.py')) {
    for (const m of text.matchAll(/^@\w+\.(get|post|put|route)\(\s*['"](\/[^'"]*)['"]([^\n]*)/gim)) {
      const def = text.indexOf('def ', m.index);
      const body = text.indexOf('\n', def);
      const end = /\n(?=\S)/.exec(text.slice(body + 1));
      const verb = m[1]!.toLowerCase();
      out.push({ methods: verb === 'route' ? (/methods/.test(m[3]!) ? [...m[3]!.matchAll(/GET|POST|PUT/g)].map((x) => x[0]) : ['GET']) : [verb.toUpperCase()],
        path: m[2]!, from: m.index, to: end ? body + 1 + end.index : text.length });
    }
    return out;
  }
  // app.get('/x', …)
  for (const m of text.matchAll(new RegExp(`\\b${WORD}\\s*\\.\\s*(get|post|put)\\s*\\(\\s*(['"\`])(/[^'"\`\\s)]*)\\2\\s*,`, 'g'))) {
    out.push({ methods: [m[1]!.toUpperCase()], path: m[3]!, from: m.index, to: balanced(text, m.index, '(') });
  }
  // if (… pathname === '/x' …) { … }   or   … return …;
  for (const m of text.matchAll(/\bif\s*\(/g)) {
    const head = balanced(text, m.index, '(');
    const cond = text.slice(m.index, head);
    const paths = [...cond.matchAll(/\w\s*===?\s*(['"`])(\/[^'"`\s)]*)\1/g)].map((x) => x[2]!);
    if (!paths.length) continue;
    const next = /\S/.exec(text.slice(head));
    const start = head + (next?.index ?? 0);
    const line = text.indexOf(';', start);
    const to = text[start] === '{' ? balanced(text, start) : line < 0 ? text.length : line + 1;
    const said = [...cond.matchAll(/['"](GET|POST|PUT|DELETE|PATCH)['"]/g)].map((x) => x[1]!);
    const body = text.slice(start, to);
    const methods = said.length ? said : [...new Set(['GET', ...[...body.matchAll(/method\s*===?\s*['"](POST|PUT)['"]/g)].map((x) => x[1]!)])];
    for (const path of paths) out.push({ methods, path, from: m.index, to });
  }
  // routes: { '/x': { GET: … } }  ·  '/x': (req) => …
  for (const m of text.matchAll(/(['"`])(\/[^'"`\s]*)\1\s*:\s*\{/g)) {
    const to = balanced(text, m.index);
    for (const v of text.slice(m.index, to).matchAll(/\b(GET|POST|PUT)\s*(?::|\()/g)) {
      const from = m.index + v.index;
      const brace = text.indexOf('{', from);
      const comma = text.indexOf('\n', from);
      out.push({ methods: [v[1]!], path: m[2]!, from, to: brace > 0 && brace < to && (comma < 0 || brace < comma) ? balanced(text, brace) : comma < 0 ? to : comma });
    }
  }
  return out;
}

/** name → body of every plain function of the app. */
function functionsOf(files: readonly (readonly [string, string])[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const [file, text] of files) {
    if (file.endsWith('.py')) {
      for (const m of text.matchAll(/^def\s+(\w+)\([^\n]*\n((?:[ \t]+[^\n]*\n|\n)*)/gm)) out.set(m[1]!, m[2]!);
      continue;
    }
    for (const m of text.matchAll(new RegExp(`(?:function\\s+(${WORD})\\s*\\(|(?:const|let|var)\\s+(${WORD})\\s*=\\s*(?:async\\s*)?(?:\\([^)]*\\)|${WORD})\\s*(?::[^=]+)?=>)`, 'g'))) {
      const brace = text.indexOf('{', m[1] ? balanced(text, m.index, '(') : m.index + m[0].length);
      const line = text.indexOf('\n', m.index);
      const arrow = m[2] && (brace < 0 || (line >= 0 && line < brace));
      out.set((m[1] ?? m[2])!, arrow ? text.slice(m.index + m[0].length, line < 0 ? undefined : line) : text.slice(brace, balanced(text, brace)));
    }
  }
  return out;
}

export type ReadAnswer = { readonly open: readonly string[]; /** visitors' words are kept, and no route was seen that hands them over without a lock */ readonly locked: boolean };

/** What the source says by itself. `served` = the addresses of data files standing in a folder anybody can fetch from. */
export function readOpenList(source: Record<string, string>, served: readonly { address: string; file: string }[] = []): ReadAnswer {
  const files = Object.entries(source).filter(([path]) => /\.(?:[cm]?[jt]s|py)$/i.test(path)).map(([path, text]) => [path, bare(path, text)] as const);
  const functions = functionsOf(files);
  const withCalls = (body: string): string => {
    const seen = new Set<string>();
    let all = body;
    for (let i = 0; i < 3; i += 1) {
      for (const m of all.matchAll(new RegExp(`\\b(${WORD})\\s*\\(`, 'g'))) {
        const name = m[1]!;
        if (!seen.has(name) && functions.has(name)) { seen.add(name); all += `\n${functions.get(name)}`; }
      }
    }
    return all;
  };
  const routes = files.flatMap(([file, text]) => routesOf(file, text).map((route) => ({ ...route, file, body: text.slice(route.from, route.to) })));

  // where a visitor's words are put
  const names = new Set<string>(), tables = new Set<string>(), places = new Set<string>();
  for (const route of routes.filter((r) => r.methods.some((m) => m === 'POST' || m === 'PUT'))) {
    const body = withCalls(route.body);
    for (const m of body.matchAll(new RegExp(`\\b(${WORD}(?:\\.${WORD})?)\\s*\\.\\s*(?:push|unshift|append|add|set)\\s*\\(`, 'g'))) if (!/headers|params|classList|seen/i.test(m[1]!)) names.add(m[1]!);
    for (const m of body.matchAll(new RegExp(`\\b(${WORD})\\s*=\\s*\\[\\s*\\.\\.\\.\\s*\\1`, 'g'))) names.add(m[1]!);
    for (const m of body.matchAll(/INSERT\s+(?:OR\s+\w+\s+)?INTO\s+["'`]?(\w+)/gi)) tables.add(m[1]!);
    for (const m of body.matchAll(new RegExp(`(?:writeFile(?:Sync)?|appendFile(?:Sync)?|Bun\\.write|open)\\s*\\(\\s*(['"\`][^'"\`]+['"\`]|${WORD})`, 'g'))) places.add(m[1]!);
    for (const m of body.matchAll(new RegExp(`rename(?:Sync)?\\s*\\([^,\\n]+,\\s*(['"\`][^'"\`]+['"\`]|${WORD})`, 'g'))) places.add(m[1]!);
  }
  if (!names.size && !tables.size && !places.size) return { open: [], locked: false };

  const reads = (body: string): boolean => [...places].some((place) => new RegExp(`(?:readFile(?:Sync)?|Bun\\.file|open)\\s*\\([^\\n]*${esc(place)}`).test(body))
    || [...tables].some((table) => new RegExp(`SELECT\\s+(?!count\\s*\\()[\\s\\S]{1,300}?\\bFROM\\s+["'\`]?${esc(table)}\\b`, 'i').test(body));
  // functions that give the list back to who calls them
  const givers = new Set<string>();
  for (let i = 0; i < 2; i += 1) for (const [name, body] of functions) {
    if (reads(body) || [...givers].some((g) => new RegExp(`return\\s[^;\\n]*\\b${esc(g)}\\(`).test(body)) || [...names].some((n) => new RegExp(`return\\s+${esc(n)}\\b\\s*(?:;|\\n|$|\\.(?:slice|sort|filter|toSorted)\\b)`).test(body))) givers.add(name);
  }

  /** The answer carries people: the whole list, or a name or number out of it. */
  const hands = (body: string): boolean => {
    if ([...places].some((place) => new RegExp(`(?:sendFile|send_file|createReadStream|new Response\\(\\s*Bun\\.file)\\s*\\(?[^\\n]*${esc(place)}`).test(body))) return true;
    const known = new Set([...names, ...[...givers].map((g) => `${g}(`)]);
    const holds = (text: string): boolean => reads(text) || [...known].some((k) => new RegExp(`(?<![\\w$.])${esc(k)}${k.endsWith('(') ? '' : '\\b'}`).test(text));
    for (let i = 0; i < 3; i += 1) {
      for (const m of body.matchAll(new RegExp(`(?<![\\w$.])(${WORD})(?:\\s*:[^=\\n]{1,60})?\\s*=(?!=|>)([^;]{0,400}?)(?:;|\\n(?!\\s*[.)\\]?:]))`, 'g'))) {
        const from = m[2]!;
        if (/=>\s*\{?\s*$/.test(from) || !holds(from) || /\.(?:length|size|some|every|includes|has)\b|\blen\(|\bcount\s*\(/i.test(from)) continue;
        if (!/\.map\(|\bfor\b/.test(from) || PERSON.test(from.slice(from.search(/\.map\(|\bfor\b/)))) known.add(m[1]!);
      }
    }
    return [...known].some((name) => {
      const it = `(?<![\\w$.])${esc(name)}${name.endsWith('(') ? '[^)\\n]*\\)' : '\\b'}(?!\\s*\\.\\s*(?:length|size|push|unshift|append|add|set|some|every|includes|has)\\b)`;
      const whole = new RegExp(`(?:json|stringify|jsonify|dumps|send|end|Response|return)\\w*\\s*\\(?\\s*(?:res\\s*,\\s*\\d+\\s*,\\s*)?(?:JSON\\.stringify\\(\\s*)?(?:\\{(?:[^{}\\n]{0,80}?[:,])?\\s*|\\[\\s*\\.\\.\\.\\s*)?(?:Array\\.from\\(\\s*)?(?:await\\s+)?${it}(?!\\s*\\.\\s*map)(?!\\s*:)`);
      const each = new RegExp(`${it}[^;]{0,120}?\\.\\s*map\\s*\\([\\s\\S]{0,400}`).exec(body);
      const loop = new RegExp(`for\\s*(?:\\(\\s*(?:const|let)\\s+)?[\\w$\\[\\]{}, ]+\\s+(?:of|in)\\s+${it}[\\s\\S]{0,400}`).exec(body);
      return whole.test(body) || (!!each && PERSON.test(each[0])) || (!!loop && PERSON.test(loop[0]));
    });
  };

  // a lock may stand before the routes: then no route is called open by reading alone
  const outside = files.some(([file, text]) => {
    let rest = text;
    for (const r of routes.filter((x) => x.file === file).sort((a, b) => b.from - a.from)) rest = rest.slice(0, r.from) + rest.slice(Math.max(r.from, r.to));
    return LOCK.test(rest);
  });
  const lists = routes.filter((r) => r.methods.includes('GET') && !/log-?in|sign-?in/i.test(r.path)).filter((r) => hands(withCalls(r.body)));
  const guarded = lists.filter((r) => LOCK.test(withCalls(r.body)));
  const unsure = lists.filter((r) => !guarded.includes(r) && (outside || ASKED.test(r.body)));
  const files2 = served.filter(({ file }) => [...places].some((place) => {
    const base = file.split('/').at(-1)!;
    return place.includes(base) || files.some(([, text]) => new RegExp(`\\b${esc(place)}\\s*=[^\\n]*${esc(base)}`).test(text));
  }));
  const open = [...new Set([...lists.filter((r) => !guarded.includes(r) && !unsure.includes(r)).map((r) => r.path), ...files2.map((x) => x.address)])];
  return { open, locked: !open.length && !unsure.length };
}
