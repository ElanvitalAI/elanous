# Atelier sample works

The three fictional, picture-free booths in `examples` are portable Pavilion
projects. To make a project file from a sample, run this from the installed
plugin directory (Python 3 is required):

```sh
python3 -c 'import base64,pathlib; pathlib.Path("row.pavilion").write_bytes(base64.b64decode(pathlib.Path("examples/row.pavilion.base64").read_bytes()))'
```

Replace `row` in both places with `corner` or `island` for the other works.
Open Pavilion, choose **Projects → Open**, and select the resulting `.pavilion`
file. Change its size, form, lighting or colors and save it as your own project.
The booth view runs locally, for free, without an external account or API key.
Optional online generation tools are not needed for these projects.
