import { AsyncLocalStorage } from 'node:async_hooks';
import { isOperationalEnv } from './operational-env.js';

// Keep operational paths private to each simulation turn without hiding them
// from unrelated asynchronous work in the same process.
const scopes = new AsyncLocalStorage<Record<string, string | undefined>>();
const parent = process.env;
// Load the policy before intercepting process.env reads made by the YAML parser.
isOperationalEnv('LAND_TRAIN_QUEUE');
const localKey = (key: PropertyKey) => typeof key === 'string' && isOperationalEnv(key);
const targetFor = (key: PropertyKey) => localKey(key) ? scopes.getStore() ?? parent : parent;
process.env = new Proxy({} as NodeJS.ProcessEnv, {
  get: (_target, key) => Reflect.get(targetFor(key), key),
  set: (_target, key, value) => Reflect.set(targetFor(key), key, String(value)),
  deleteProperty: (_target, key) => Reflect.deleteProperty(targetFor(key), key),
  has: (_target, key) => Reflect.has(targetFor(key), key),
  ownKeys: () => {
    const local = scopes.getStore();
    return local ? [...Reflect.ownKeys(parent).filter(key => !localKey(key)), ...Reflect.ownKeys(local)] : Reflect.ownKeys(parent);
  },
  getOwnPropertyDescriptor: (_target, key) => {
    const descriptor = Reflect.getOwnPropertyDescriptor(targetFor(key), key);
    return descriptor && { ...descriptor, configurable: true };
  },
  defineProperty: (_target, key, descriptor) => Reflect.defineProperty(targetFor(key), key, descriptor),
});

export function withIsolatedOperationalEnv<T>(run: () => T): T {
  const local: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(process.env)) if (isOperationalEnv(key)) local[key] = value;
  return scopes.run(local, run);
}
