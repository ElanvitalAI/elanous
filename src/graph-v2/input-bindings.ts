// Identity follows the lowered node payload, without adding fields to the runner input or its version hash.
const literalInputs = new WeakSet<object>();
export function isOldFormLiteralInput(input: unknown): boolean {
  return !!input && typeof input === 'object' && literalInputs.has(input);
}
export function markOldFormLiteralInput(input: unknown): void {
  if (input && typeof input === 'object') literalInputs.add(input);
}

/** Resolve whole-value Graph v2 bindings for node input payloads. */
export function bindGraphV2NodeInput(
  nodeInput: unknown,
  graphInput: unknown,
  outputs: Readonly<Record<string, unknown>>,
): unknown {
  if (isOldFormLiteralInput(nodeInput)) return nodeInput;
  const root = graphInput && typeof graphInput === 'object'
    ? graphInput as Record<string, unknown> : {};
  const omittedOptional = Symbol('omitted optional graph input');
  const resolvePath = (value: unknown, path: string, reference: string, optional = false): unknown => {
    const parts = path.split('.');
    if (parts.some(part => ['__proto__', 'prototype', 'constructor'].includes(part)))
      throw new Error(`unbound graph input reference: ${reference}`);
    let current = value;
    for (const part of parts) {
      if (current === null || typeof current !== 'object' || !Object.hasOwn(current, part)) {
        if (optional) return omittedOptional;
        throw new Error(`unbound graph input reference: ${reference}`);
      }
      current = (current as Record<string, unknown>)[part];
    }
    if (current === undefined) {
      if (optional) return omittedOptional;
      throw new Error(`unbound graph input reference: ${reference}`);
    }
    return current;
  };
  const visit = (value: unknown): unknown => {
    if (typeof value === 'string') {
      if (value === '$input') {
        if (graphInput === undefined) throw new Error(`unbound graph input reference: ${value}`);
        return graphInput;
      }
      const optionalInput = /^\$input\.([A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)\?$/.exec(value);
      if (optionalInput) return resolvePath(root, optionalInput[1]!, value, true);
      // Node IDs may contain dots, underscores, digits and uppercase characters. Match
      // the longest actual ID before the explicit result boundary, not the first dot.
      if (!value.startsWith('$input.') && !value.startsWith('$context.') &&
          /^\$[A-Za-z0-9_][A-Za-z0-9._-]*\.result(?:\.[A-Za-z0-9_-]+)*$/.test(value)) {
        const outputId = Object.keys(outputs)
          .filter(id => value.startsWith(`$${id}.result`) &&
            (value.length === id.length + 8 || value[id.length + 8] === '.'))
          .sort((a, b) => b.length - a.length)[0];
        if (outputId) {
          const path = value.slice(outputId.length + 2);
          return resolvePath(outputs[outputId], path, value);
        }
        throw new Error(`unbound graph output reference: ${value}`);
      }
      const reference = /^\$(input|context|[A-Za-z0-9_][A-Za-z0-9_-]*)(?:\.([A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*))?$/.exec(value);
      if (!reference) return value;
      const [, source, path] = reference;
      if (source === 'input') return path ? resolvePath(root, path, value) : graphInput;
      if (source === 'context') {
        if (!Object.hasOwn(root, 'context') || root.context === undefined || root.context === null)
          throw new Error(`unbound graph input reference: ${value}`);
        return path ? resolvePath(root.context, path, value) : root.context;
      }
      const localInput = nodeInput && typeof nodeInput === 'object' && !Array.isArray(nodeInput)
        ? nodeInput as Record<string, unknown> : {};
      if (Object.hasOwn(outputs, source!)) {
        const output = outputs[source!];
        if (output === undefined) throw new Error(`unbound graph output reference: ${value}`);
        return path ? resolvePath(output, path, value) : output;
      }
      if (Object.hasOwn(localInput, source!)) {
        const local = localInput[source!];
        if (local === undefined) throw new Error(`unbound graph input reference: ${value}`);
        return path ? resolvePath(local, path, value) : local;
      }
      throw new Error(`unbound graph output reference: ${value}`);
    }
    if (Array.isArray(value)) return value.map(item => {
      const bound = visit(item);
      return bound === omittedOptional ? undefined : bound;
    });
    if (value && typeof value === 'object') return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, visit(item)])
        .filter(([, item]) => item !== omittedOptional),
    );
    return value;
  };
  const bound = visit(nodeInput);
  return bound === omittedOptional ? undefined : bound;
}

/** Bind a declared store write and seal only its owner-scoped payload for dispatch. */
export function bindGraphV2StoreWriteInput(
  nodeInput: unknown,
  graphInput: unknown,
  outputs: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const bound = bindGraphV2NodeInput(nodeInput, graphInput, outputs);
  if (!bound || typeof bound !== 'object' || Array.isArray(bound)) throw new Error('invalid graph store write input');
  const input = bound as Record<string, unknown>;
  const context = graphInput && typeof graphInput === 'object' && !Array.isArray(graphInput)
    ? (graphInput as Record<string, unknown>).context : undefined;
  const memberId = context && typeof context === 'object' && !Array.isArray(context)
    ? (context as Record<string, unknown>).memberId : undefined;
  if (typeof memberId !== 'string' || !memberId || input.owner !== memberId || input.ownerScoped !== true
    || !['create', 'upsert', 'append', 'write'].includes(String(input.op))
    || typeof input.collection !== 'string' || !input.collection || input.value === undefined
    || (input.op === 'upsert' && (typeof input.key !== 'string' || !input.key)))
    throw new Error('invalid owner-scoped graph store write');
  const fields = ['op', 'collection', 'owner', 'key', 'value', 'ownerScoped', 'status', 'idempotencyKey'] as const;
  const payload = Object.fromEntries(fields.filter(field => Object.hasOwn(input, field)).map(field => [field, input[field]]));
  return { ...payload, __validatedWrite: Object.hasOwn(input, '__validatedWrite')
    ? input.__validatedWrite : structuredClone(payload) };
}
