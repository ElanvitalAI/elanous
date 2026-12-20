# S16 Markdown outputs

Install this directory with the Elanous plugin installer. Run the installed graph with
`title` and `markdown` in the input JSON. Typst must be on the runner's PATH. The
`render` result contains the PDF and HTML paths.

To publish, put `weave-md-outputs-publisher.yaml` in the graph runner's state root and
set `endpoint` to the HTTPS URL of the tailnet publishing service. The service accepts
a PUT with a `text/html` body and returns JSON containing the published tailnet `url`.
Configure access on the tailnet service. The graph makes a single publication attempt
and pauses for a person if the publisher is missing or the attempt fails. The rendered
files remain available in either case.
