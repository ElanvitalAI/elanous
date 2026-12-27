import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FinanceResults } from '../../components/finance-results';
import { StudioList, type StudioRow } from '@/components/shell/StudioList';
import type { FinancePage } from '../../../../../src/domains/finance-page-types';

export const renderFinanceResults = (page: FinancePage): string => renderToStaticMarkup(createElement(FinanceResults, { page }));
export const renderFinanceStudioLink = (studio: StudioRow): string => renderToStaticMarkup(createElement(StudioList, { studios: [studio] }));
