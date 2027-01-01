import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import type { OutputCard } from '../../../../../../src/rtcu/output-card-types';
import { OutputCardView } from './OutputCardView';

/** Drive the shipped chat card while replacing only the browser language. */
export async function renderChatCard(card: OutputCard, language: string) {
  const oldNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const globals = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const oldAct = globals.IS_REACT_ACT_ENVIRONMENT;
  globals.IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language } });
  let view!: ReturnType<typeof create>;
  try {
    await act(async () => { view = create(createElement(OutputCardView, { card })); });
  } catch (error) {
    if (oldNavigator) Object.defineProperty(globalThis, 'navigator', oldNavigator);
    else Reflect.deleteProperty(globalThis, 'navigator');
    globals.IS_REACT_ACT_ENVIRONMENT = oldAct;
    throw error;
  }
  return {
    root: view.root,
    async dispose() {
      try { await act(async () => view.unmount()); }
      finally {
        if (oldNavigator) Object.defineProperty(globalThis, 'navigator', oldNavigator);
        else Reflect.deleteProperty(globalThis, 'navigator');
        globals.IS_REACT_ACT_ENVIRONMENT = oldAct;
      }
    },
  };
}
