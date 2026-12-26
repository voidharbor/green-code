![green-code: OpenCode profile for local Ollama models](docs/banner.jpg)

# green-code

A profile for [OpenCode](https://opencode.ai) that runs it on models served by Ollama on your own machine. It is OpenCode with a green theme, a panel that shows the last file the agent changed, and settings for local models.

It keeps its own config files, so a normal `opencode` setup on the same machine is left alone.

## Use it from another computer

You can also run it on a Mac or a Linux computer that has no models of its own. It then signs in to a model server over the internet, and the models run there. Windows is not covered yet.

You need the server address, a username and an invite code from the person who runs the server.

1. Install OpenCode with its official installer:

   ```
   curl -fsSL https://opencode.ai/install | bash
   ```

2. Get green-code and link the launcher onto your PATH:

   ```
   git clone https://github.com/voidharbor/green-code.git ~/green-code
   mkdir -p ~/.local/bin
   ln -s ~/green-code/green-code ~/.local/bin/green-code
   ```

   The repo is private, so the clone asks for a GitHub login that has access to it. On a Mac, the first `git` command may offer to install Apple's command line tools. Accept, then run it again.

3. Put `~/.local/bin` on your PATH if it is not there yet. On a Mac:

   ```
   echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc
   ```

   On Linux with bash, use `~/.bashrc` in place of `~/.zshrc`. Then open a new terminal window.

4. Sign in, with the address you were given:

   ```
   green-code login https://THE-ADDRESS
   ```

   The first time, type the invite code where it asks for the password. It then asks you to choose your own password, 10 to 200 characters, typed twice. The invite code works once. After that, use your own password.

5. Go to the folder you want to work in and type `green-code`.

Type `/models` inside the screen to switch models. `green-code models` fetches the current list from the server and prints it. The server sends only the names of the models and their context sizes. The launcher checks them and writes the OpenCode config itself, so the server cannot add plugins or commands to it.

`green-code whoami` shows who is signed in. `green-code logout` signs out and removes the sign-in from the computer. The next `green-code login` remembers the address. If you sign in again while you are signed in, the old sign-in is ended once the new one has worked.

The sign-in is kept in `~/.config/green-code`, readable only by you. Nothing personal is written to the `green-code` folder.

It runs with `--auto` here too: the model edits files and runs commands on your computer without asking. Read "Know this before you run it" below first.

## What is in here

| File | What it does |
|---|---|
| `green-code` | The launcher. Signs in and out, points OpenCode at the right config files and starts it. |
| `opencode.json` | The Ollama provider and the list of models, for the machine that runs Ollama. When you are signed in, the launcher writes another one to `~/.config/green-code` from the server's list of models. |
| `server-url` | The address `green-code login` uses when none is given. `https://not-set.invalid` means not set. |
| `tui.json` | The `matrix` theme and the edit panel. |
| `follow-edits.tsx`, `latest-edit.mjs` | The "Latest edit" panel. In a wide terminal it sits in the sidebar and shows the last diff, up to 48 lines. At 120 columns or less it is a two line strip at the bottom. |
| `local-sampling.mjs` | Sends temperature 0.7 and top_p 0.8 with every request to the Ollama models, on this machine or on the server. Ollama's OpenAI-compatible endpoint needs them on each request. |
| `tests/` | `bash tests/run.sh` checks the launcher against a fake server. It needs Python 3. |

## What you need

This section and the next two are for the machine that runs the models.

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

The models in `opencode.json` are the ones on Deep Thought, the machine this is used on:

| Name | What | Context |
|---|---|---|
| `qwen4-2bit` | Qwen4 35B, 2 bit. Fits on the graphics card whole, about 130 tokens per second. The default. | 65536 |
| `qwen4-3bit` | Qwen4 35B, 3 bit. Better answers, but a little too big for the card, about 55 tokens per second. | 32768 |
| `qwen4-3bit-abliterated` | The 3 bit model with refusals removed. | 32768 |

Only one model is loaded at a time. Switching takes about 20 seconds. The first answer after the machine starts can take about 2 minutes. That is a one time setup step, not a hang.

On any other machine those names do not exist. To use your own:

1. Run `ollama list` and copy the name of the model you want.
2. In `opencode.json`, replace a key under `models` with that name and change the `model` line near the top to `ollama/<that name>`. Set `limit.context` to the context size the model really runs with.

`green-code models` prints the models OpenCode can see, so you can check the edit.

If Ollama runs on another machine, change `baseURL` in `opencode.json` to that machine's address, and set the environment variable `GREEN_CODE_LOCAL_URL` to the same address without `/v1`. The launcher checks that address before it starts.

## Use

```
green-code                       start in the current folder
green-code ~/some/project        start in that folder
green-code run "fix the test"    send one prompt, no full screen app
green-code models                any other opencode command passes straight through
green-code help                  list the commands
```

If you are signed in to a server, it uses the server. If not, it uses Ollama on this machine. To go back to Ollama on this machine, run `green-code logout`.

## Know this before you run it

- It starts OpenCode with `--auto`. Anything that is not explicitly denied is approved without asking, so the model edits files and runs commands on its own. Run it in a folder you can restore, such as a git repo with your work committed.
- If you are not signed in and Ollama is not running, it says `Not signed in` and stops. If the model name is not in `ollama list`, OpenCode still opens and the first message fails.
- `limit.context` has to match the context the Ollama model really runs with. If the model's is smaller, Ollama drops the oldest part of the conversation without saying so.
- The panel uses OpenCode's TUI plugin API, and an OpenCode update can break it. If the screen fails to start after an update, delete the `plugin` line from `tui.json`.
