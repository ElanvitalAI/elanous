import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { StudioList, type StudioRow } from './StudioList';

/** Server rendering is also used by the desktop sim to exercise the displayed component. */
export function renderStudioList(studios: StudioRow[]): string {
  return renderToStaticMarkup(React.createElement(StudioList, { studios }));
}
