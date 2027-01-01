import type { ComponentType } from 'react';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';

/** The part of the sheet where the AI draws along. It stands in the lower bar and gets the open board. */
export type DrawTogetherView = ComponentType<{ readonly board: ExcalidrawImperativeAPI | null }>;
export const together: null | (() => Promise<{ readonly default: DrawTogetherView }>) = () => import('../../components/draw-together/DrawTogether');
