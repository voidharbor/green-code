![green-code: OpenCode profile for local Ollama models](docs/banner.jpg)

# green-code

A profile for [OpenCode](https://opencode.ai) that runs it on models served by Ollama on your own machine. It is OpenCode with a green theme, a panel that shows the last file the agent changed, and settings for two local models.

It keeps its own config files, so a normal `opencode` setup on the same machine is left alone.

## What is in here

| File | What it does |
|---|---|
| `green-code` | The launcher. Points OpenCode at the config files in this folder and starts it. |
| `opencode.json` | The Ollama provider and the list of models. |
| `tui.json` | The `matrix` theme and the edit panel. |
| `follow-edits.tsx`, `latest-edit.mjs` | The "Latest edit" panel. In a wide terminal it sits in the sidebar and shows the last diff, up to 48 lines. At 120 columns or less it is a two line strip at the bottom. |
| `local-sampling.mjs` | Sends temperature 0.7 and top_p 0.8 with every request to the local models. Ollama's OpenAI-compatible endpoint needs them on each request. |

## What you need

1. OpenCode. This was written against version 1.18.34.
2. Ollama running on the same machine, on its default port 11434.
3. A model in Ollama that supports tool calling.

## Install

```
git clone https://github.com/voidharbor/green-code.git ~/green-code
mkdir -p ~/.local/bin
ln -s ~/green-code/green-code ~/.local/bin/green-code
```

The repo is private, so the clone asks for a GitHub login. `gh repo clone voidharbor/green-code ~/green-code` works too.

Make sure `~/.local/bin` is on your PATH.

## Set your models

The two models in `opencode.json` are named `jarvis-ornith-ctx131072` and `jarvis-q4-ctx131072-mtp`. Those names only exist on the PC this was built on. On any other machine:

1. Run `ollama list` and copy the name of the model you want.
2. In `opencode.json`, replace a key under `models` with that name. Set `limit.context` to the context size your model really runs with.
3. Put the same name in the `localModels` list at the top of `local-sampling.mjs`. Without this the temperature and top_p settings are not sent.

`green-code models` prints the models OpenCode can see, so you can check the edit.

If Ollama runs on another machine, change `baseURL` in `opencode.json` to that machine's address.

## Use

```
green-code                       start in the current folder
green-code ~/some/project        start in that folder
green-code run "fix the test"    send one prompt, no full screen app
green-code models                any other opencode command passes straight through
```

## Know this before you run it

- It starts OpenCode with `--auto`. Anything that is not explicitly denied is approved without asking, so the model edits files and runs commands on its own. Run it in a folder you can restore, such as a git repo with your work committed.
- If Ollama is not running, or the model name is not in `ollama list`, OpenCode still opens and the first message fails.
- `limit.context` is set to 131072 tokens. If the Ollama model runs with a smaller context, Ollama drops the oldest part of the conversation without saying so. Lower the number to match.
- The panel uses OpenCode's TUI plugin API, and an OpenCode update can break it. If the screen fails to start after an update, delete the `plugin` line from `tui.json`.
