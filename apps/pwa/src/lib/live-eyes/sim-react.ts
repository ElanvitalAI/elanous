// React must resolve from the same PWA package as the card under test.
export { act, createElement } from 'react';
export async function simCreateRoot(element: Element) {
  const { createRoot } = await import('react-dom/client');
  return createRoot(element);
}
