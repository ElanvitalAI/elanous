# Finance paper rules

Run the `finance-paper-rule` weave with input containing a `rule` (symbol, side,
quantity, `when` as `at-or-below` or `at-or-above`, and price) and an `event`
(id, symbol, price). The result is a hypothetical order at the supplied event price,
not a fill, forecast, or broker submission. Prices, fees and market liquidity are
not independently verified. Each event ID is recorded once per workspace; a retry returns the stored decision
with `replayed: true`. Reusing an ID with different rule or event data is rejected.
Each workspace keeps explicit daily and loss limits for paper rules. Calls without limits use the saved workspace limits; if none are saved, the call fails with “Paper rule limits are missing” rather than running without a limit. A stopped rule can be reopened only with explicit approval from the authenticated person; a weave, AI, or input file cannot authorize reopening. Do not use paper rules for autonomous trading.

## Try three local examples

The fictional inputs in `examples/buy-dip.json`, `examples/sell-rise.json`, and
`examples/no-match.json` run the included paper-rule weave for free, without a
broker account or API key. From the installed plugin directory, open any JSON
file in a text editor, change its rule, event or limits (orders a day, loss), and run:

```sh
elanous graph run graph/paper-rule.yaml --input "$(cat examples/buy-dip.json)" --json
```

The limits in an example become the saved limits of this workspace: put your own
there if you already have some. Use a new event `id` when changing the input: each workspace remembers the
first decision for an ID and rejects different input under that ID. The output
is hypothetical; it is not an order sent to a broker.
