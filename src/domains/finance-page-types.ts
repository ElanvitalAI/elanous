// The shape of the finance page, alone: the screen build reads this file and must not pull in the market-data code behind it.
export interface FinanceNumber { value: number; source: string; time: string }
export interface FinanceItem { title: string; date: string; url?: string; source: string; retrievedAt: string; numbers?: { label: string; number: FinanceNumber }[] }
export interface FinanceSection { status: 'ok' | 'unavailable'; items: FinanceItem[] }
export interface FinanceStock { symbol: string; name: string; source: string; retrievedAt: string; marketCap?: FinanceNumber; dividendYield?: FinanceNumber; news: FinanceSection; filings: FinanceSection; flows: FinanceSection }
export interface FinancePage { stocks: FinanceStock[]; observedAt: string }
