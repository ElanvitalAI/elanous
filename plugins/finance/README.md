# Finance paper rules

Run the `finance-paper-rule` weave with input containing a `rule` (symbol, side,
quantity, `when` as `at-or-below` or `at-or-above`, and price) and an `event`
(id, symbol, price). The result is a hypothetical order at the supplied event price,
not a fill, forecast, or broker submission. Prices, fees and market liquidity are
not independently verified. Each event ID is recorded once per workspace; a retry returns the stored decision
with `replayed: true`. Reusing an ID with different rule or event data is rejected.
The weave does not yet provide daily/loss stops; do not use it for autonomous trading.
