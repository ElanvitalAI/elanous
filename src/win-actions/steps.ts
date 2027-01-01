export type ActionStep = { id: string; do: string; input: unknown };

// Descriptors are data, not a workflow language: only references to earlier results are allowed.
export function validateSteps(value: unknown, actionNames: Set<string>): asserts value is ActionStep[] {
  if (!Array.isArray(value) || value.length === 0) throw Error('steps must be a non-empty array');
  const previous = new Set<string>();
  const visit = (v: unknown): void => {
    if (typeof v === 'string') {
      for (const match of v.matchAll(/\$\{([^}]*)\}/g)) {
        const parts = match[1].split('.');
        if (parts.length < 2 || parts.some(part => !/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(part)) || !previous.has(parts[0])) throw Error(`invalid step reference ${match[0]}`);
      }
      if (v.replace(/\$\{[^}]*\}/g, '').includes('${')) throw Error('invalid step reference');
    } else if (Array.isArray(v)) v.forEach(visit);
    else if (v && typeof v === 'object') Object.values(v).forEach(visit);
  };
  for (const step of value) {
    if (!step || typeof step !== 'object' || Array.isArray(step) || Object.keys(step).some(k => !['id', 'do', 'input'].includes(k)) || typeof step.id !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(step.id) || previous.has(step.id) || typeof step.do !== 'string' || !actionNames.has(step.do) || !Object.hasOwn(step, 'input')) throw Error('invalid step or unknown action');
    visit(step.input);
    previous.add(step.id);
  }
}

export function resolveStepInput(value: unknown, results: Record<string, unknown>): unknown {
  if (typeof value === 'string') {
    const resolve = (path: string): unknown => {
      let current: unknown = results;
      for (const part of path.split('.')) {
        if (!current || typeof current !== 'object' || !Object.hasOwn(current, part)) throw Error(`missing result reference \${${path}}`);
        current = (current as Record<string, unknown>)[part];
      }
      return current;
    };
    const exact = /^\$\{([^}]+)\}$/.exec(value);
    if (exact) return resolve(exact[1]);
    return value.replace(/\$\{([^}]+)\}/g, (_match, path: string) => {
      const result = resolve(path);
      if (typeof result !== 'string' && typeof result !== 'number' && typeof result !== 'boolean') throw Error(`non-scalar result reference \${${path}}`);
      return String(result);
    });
  }
  if (Array.isArray(value)) return value.map(item => resolveStepInput(item, results));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolveStepInput(item, results)]));
  return value;
}
