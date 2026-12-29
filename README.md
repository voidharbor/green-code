![green-code, for local Ollama models](docs/banner.jpg)

# green-code

A coding agent for the terminal that runs on models served by Ollama on your own machine. It has four terminal looks with animated mascots, a panel that shows the last file the agent changed, and settings for local models. When you are signed in to a model server there is also the effort `ultracode`. It is off until you switch it on, and it sends questions to Claude over the internet, see "ultracode" below. It can also list the models of your own Venice AI account, which is off until you switch it on as well, see "Venice AI models" below.

It keeps its own config files, so a normal `opencode` setup on the same machine is left alone.

## Use it from another computer

You can also run it on a Mac or a Linux computer that has no models of its own. It then signs in to a model server over the internet, and the models run there. Windows is not covered yet.

You need the server address, a username and an invite code from the person who runs the server.

Paste one line into Terminal, with your address at the end:

```
curl -fsSL https://raw.githubusercontent.com/voidharbor/green-code/main/install.sh | bash -s -- https://THE-ADDRESS
```

It installs OpenCode 1.18.34 if you have none, puts green-code in `~/green-code`, adds the `green-code` command and goes straight on to the sign-in. Type the username, then the invite code where it asks for the password. Nothing shows while you type the code. It then asks you to choose your own password, 10 to 200 characters, typed twice. The invite code works once.

If Claude Code is on the computer, it finishes with `green-code import`, see "Bring in your Claude Code setup" below.

When it is done, open a new terminal window, go to the folder you want to work in and type `green-code`.

On a Mac that has never used developer tools, the line first opens Apple's window to install its command line tools. Click Install, wait, and paste the line again. To update green-code later, paste the same line again, or run `git -C ~/green-code pull`.

### The same by hand

1. Install OpenCode with its official installer. Ask for version 1.18.34: without a version the installer now fetches a newer OpenCode that green-code is not written for.

   ```
   curl -fsSL https://opencode.ai/install | bash -s -- --version 1.18.34
   ```

2. Get green-code and link the launcher onto your PATH:

   ```
   git clone https://github.com/voidharbor/green-code.git ~/green-code
   mkdir -p ~/.local/bin
   ln -s ~/green-code/green-code ~/.local/bin/green-code
   ```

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


Type `/models` inside the screen to pick the model, its window and the effort on one screen, see "Model, window and effort" below. Only green-code's own models are listed there: models from other providers set up on the same computer are left out, so a paid cloud model cannot be picked by accident. The one exception is Venice AI: `green-code settings venice on` adds the models of your own Venice account to the list, signed in or not, see "Venice AI models" below. To use any other provider's models, start plain OpenCode for those. `green-code models` fetches the current list from the server and prints it. The server sends only the names of the models and their context sizes. The launcher checks them and writes the config itself, so the server cannot add plugins or commands to it.

`green-code whoami` shows who is signed in. `green-code logout` signs out and removes the sign-in from the computer. The next `green-code login` remembers the address. If you sign in again while you are signed in, the old sign-in is ended once the new one has worked.

The sign-in is kept in `~/.config/green-code`, readable only by you. Nothing personal is written to the `green-code` folder. The engine reads the sign-in from that file. It is not put into the environment, so the commands the model runs and the browser tools are not handed it. They can still read the file, as any program of yours can.

It runs with `--auto` here too: the model edits files and runs commands on your computer without asking. Read "Know this before you run it" below first.

## What is in here

| File | What it does |
|---|---|
| `green-code` | The launcher. Signs in and out, picks the right config files and starts the program. |
| `project-check.py` | `green-code check`. Checks a change against the project. Needs Python 3 and uses only its standard library. |
| `check-rule.md` | What the model is told when the project-check setting is on. |
| `green-context.tsx` | Opens the `/context` list from the prompt or `/config`. |
| `context-state.mjs` | Lists the windows for the default model and saves the window and project check choices. |
| `pick-state.mjs`, `model-notes.json` | The rules of the `/models` screen for model, window and effort, and the one line it shows about each model. The screen itself is drawn by `green-config.tsx`, which also holds `/config` and `/effort`. |
| `opencode.json` | The Ollama provider and the list of models, for the machine that runs Ollama. When you are signed in, the launcher writes another one to `~/.config/green-code` from the server's list of models. |
| `server-url` | The address `green-code login` uses when none is given. `https://not-set.invalid` means not set. |
| `tui.json` | The `phosphor` theme and the list of screen plugins. |
| `green-look.tsx`, `look-state.mjs`, `buddy.json`, `phosphor.json`, `looks/` | Terminal themes, mascot frames and brightness samples for the brain. |
| `green-attached.tsx`, `attached-state.mjs`, `agents.json` | The list of attached agents and their single-line terminal badges. |
| `follow-edits.tsx`, `latest-edit.mjs` | The "Latest edit" panel. In a wide terminal it sits in the sidebar and shows the last diff, up to 48 lines. At 120 columns or less it is a two line strip at the bottom. |
| `chrome-toggle.mjs`, `browser-mcp` | `/chrome`: the switch inside the screen, and the script that starts the browser tools. |
| `claude-import.py` | `green-code import`. Needs Python 3. |
| `rules.md` | What the model is told in every chat: how to write the code and how to hand the work over. See "Rules the model follows". |
| `AGENTS.md` | For a coding agent that changes green-code itself: how to test and what not to break. |
| `local-sampling.mjs` | Sends temperature 0.7 and top_p 0.8 with every request to the Ollama models, on this machine or on the server. Ollama's OpenAI-compatible endpoint needs them on each request. For a model that is not green-code's own, it takes the text about your Claude memory notes out of what is sent. In `green-code run` it also prints one line on the error output when the last answer was cut off at its size limit. It stops a model that runs in a circle, on the count that `loop-guard.mjs` keeps. |
| `loop-guard.mjs` | Counts what one request does and says when the model runs in a circle: the same command again and again, step after step without an end, or the same thought over and over. See "When the model runs in a circle". |
| `install.sh` | Sets up OpenCode 1.18.34, green-code and the `green-code` command on a Mac or Linux computer, then starts the sign-in. |
| `tests/` | `bash tests/run.sh` checks the launcher against a fake server. It needs Python 3. |

## What you need

This section and the next two are for the machine that runs the models.

1. [OpenCode](https://opencode.ai). This was written against version 1.18.34.
2. Ollama running on the same machine, on its default port 11434.
3. A model in Ollama that supports tool calling.

## Install

```
git clone https://github.com/voidharbor/green-code.git ~/green-code
mkdir -p ~/.local/bin
ln -s ~/green-code/green-code ~/.local/bin/green-code
```

Make sure `~/.local/bin` is on your PATH.

## Set your models

The models in `opencode.json` are the ones on Deep Thought, the machine this is used on:

| Name | What | Context |
|---|---|---|
| `qwen4-2bit` | Qwen4 35B, 2 bit. Fits on the graphics card whole, about 130 tokens per second. The default. | 65536 |
| `qwen4-3bit` | Qwen4 35B, 3 bit. Better answers, but a little too big for the card, about 55 tokens per second. | 32768 |
| `qwen4-3bit-abliterated` | The 3 bit model with refusals removed. | 32768 |
| `nemotron-bolt` | NVIDIA Nemotron 3.5 Bolt E4B. Small and quick, about 240 tokens per second. Good for short questions and small edits, weaker than Qwen4 on a hard job. | 65536 |
| `ornith-2bit` | Ornith 1.5 35B, 2 bit. Fits on the graphics card whole, about 220 tokens per second. | 65536 |

Only one model is loaded at a time. Switching takes about 20 seconds. The first answer after the machine starts can take about 2 minutes. That is a one time setup step, not a hang.

On any other machine those names do not exist. To use your own:

1. Run `ollama list` and copy the name of the model you want.
2. In `opencode.json`, replace a key under `models` with that name and change the `model` line near the top to `ollama/<that name>`. Set `limit.context` to the context size the model really runs with.

`green-code models` prints the models green-code can see, so you can check the edit.

If Ollama runs on another machine, change `baseURL` in `opencode.json` to that machine's address, and set the environment variable `GREEN_CODE_LOCAL_URL` to the same address without `/v1`. The launcher checks that address before it starts.

## Use

```
green-code                       start in the current folder
green-code ~/some/project        start in that folder
green-code run "fix the test"    send one prompt, no full screen app
green-code check "fix the test"  check the change against the project
green-code models                any other command goes straight to the engine underneath
green-code import                bring in your Claude Code skills, commands and MCP servers
green-code settings              show auto-approve, project-check, context and venice
green-code help                  list the commands
```

If you are signed in to a server, it uses the server. If not, it uses Ollama on this machine. To go back to Ollama on this machine, run `green-code logout`.

## Check a change

```
green-code check --estimate
green-code check "keep the old command working"
green-code check --json --base main
green-code check --diff change.patch
```

The task in quotes is optional. By default it checks staged and unstaged changes against HEAD, plus new files that git does not ignore. Use `--base REV` for another revision or `--diff FILE` for a patch without applying it. Outside git it reads the current folder and treats the files as new.

The check sends each part of the project and the change to your model. **When signed in, this sends file contents to the server**, including files you did not change. It skips binary files, large files, long lines, links, lock files and names such as `.env` and `*.key`. A secret inside an ordinary file can still be sent. It never starts the engine, runs project code or edits files.

It checks each quote against the files and prints up to three lines with reasons. The model's thinking counts against the room for its answer: an answer that comes back empty is asked for once more with twice the room. `--json` includes every verified line, which ones were kept, skipped files and coverage. A check can miss things. It checks at most four packets of 6,000 characters each.

`--estimate` gives the part count and rough time without contacting the model. A check asks the model once for every part, one after another, and the model answers one request at a time, so a large project keeps it busy for everybody: a program should run `--estimate` first. Use `--max-seconds N` to stop starting new parts after N seconds. An answer that is still missing half as long again later, 30 seconds later at most, is given up on, and the parts left are reported as not read with the reason `time limit`. Use `--model NAME` to choose a model and `--part-tokens N` to change the part size (2,000 to 60,000). Exit codes are 0 for complete, 3 for incomplete, 2 for wrong usage and 1 if the check could not run.

The project check is on unless you turn it off. Use `green-code settings project-check off` or `green-code settings project-check on`, or change "Check changes against the whole project" in `/config`. The choice is kept in `~/.config/green-code/project-check` and takes effect the next time green-code starts. With it on, the model runs the check after its edits, fixes what is real and lists the result under Verified in the hand-off note. That costs one check per task that changed files in a git project, plus one more if the model fixes something. Each check takes from 20 seconds to a few minutes and keeps the model busy for everybody. This depends on the model following one instruction. Look for the `PROJECT CHECK` line in the note and run the check yourself if it is missing.

The setting applies to every way of starting green-code. A program that starts `green-code run` should allow time for the check after the last edit. A settings folder with no project-check file means on. A run that must not have the check needs the file with the word off in it.

## Model, window and effort: /models

`/models` opens one screen for the three things that decide how the model answers. The key for the model list and the **Model** row of `/config` open the same screen. It is a box in the middle of the terminal, the size of the engine's own lists, however large the terminal is.

- The list starts with **Recent**: the models you used last, newest first, each with the place it runs at. Below it every place where models run has a section of its own, under a line that says what the place is: green-code's own first (`Deep Thought · on your sign-in server, free`, or `Local Ollama · on this computer, free` on the machine that runs the models), then any other (`Venice AI · paid, the chat is sent there`). A chat with a model of the server leaves your computer too: it goes to the server you signed in to. Each of green-code's own models has one line on what it is for. A paid place lists all of its models too, by name, a hundred if it has them. The box shows twenty rows of the list at a time and moves through it with the arrow keys, Page Up, Page Down, Home and End, so the window and the effort stay where they are, and a line at the edge says how many more there are. `★` marks the model green-code starts on, `●` the model in use.
- **Window** shows the windows that model is offered in. The model's own window has the star.
- **Effort** shows how much the model thinks first. `max` has the star for every model: it is the default, the model decides how long to think, and every test was run with it. The row under the levels says what is known about the effort of the model under the pointer, and a level that does not work on it would have a `✗`.

Up and down move through the models, and the two rows below follow. They show what is recommended for the model under the pointer, or what is in use when it is the model in use. Left and right change the window, Tab changes the effort, and typing narrows the sections; the recent ones are left out then, so a model is found once. Typing the name of a place lists all of its models. Enter takes all three at once. Esc leaves everything as it was. With a model of another place under the pointer, the Window row says that the chat is sent there and paid there.

A pick counts for the chat that is open, from its next message on. A chat that holds more than a smaller window is tidied up at once. For the model green-code starts on, the window is also kept for new chats, in the same setting that `/context` and `green-code settings context` use. A model or an effort is not kept that way: the next start goes back to the model the server names as its default.

The line about a model comes from `model-notes.json`, which lies beside the plugins: `{"MODEL": {"note": "one plain line"}}`. A line is cut at 80 signs and is only ever shown, never run. The file in this repo holds what was measured on one machine with a 16 GB card, so the speeds in it are that machine's. A model without a line shows its window. A server does not send such lines yet.

`/context` and `/effort` still open their own lists. The plain model list, where every window is an entry of its own, is the command **Plain model list** or `/modellist`. It also opens by itself should the one screen not work with the engine.

## Pick the context window

The context window is how much chat and file text the model can hold at once. Type `/context` or open **Context window** in `/config` to see the choices for the default model. `/models` shows the same windows beside the model and the effort, and also moves the chat that is open. The last row, **Project check (friendlyfire)**, turns the same project check on or off.

| Window | What changes |
|---|---|
| Default | The window green-code uses unless you pick another. Nothing reloads. |
| A smaller limit inside green-code | Same model, same server. green-code tidies the chat up earlier, so turns stay short and quick. Nothing reloads. |
| A larger limit inside green-code | Same model, same server, more room before the chat is tidied up. A full window takes longer to read. Nothing reloads. |
| Another copy on the server | More room, slower answers. Switching reloads the model, about half a minute, and again when you switch back. Two people on different windows both wait on every turn. |

Measured on one 16 GB card with a 35B model at 2 bits, single runs: a short chat is written at about 124 tokens a second in a 65,536 window and at about 126 in a 131,072 window, so the larger window costs nothing until it fills. With 112,000 tokens loaded it writes about 109 a second. Reading a full 131,072 window for the first time takes about 30 seconds. A 262,144 window was measured once, about 70 seconds to read a full one, and not every server offers it.

From the terminal, use `green-code settings context 64k` for 65,536 tokens, `green-code settings context 256k` for 262,144, or `green-code settings context default` to clear the choice. The choice takes effect the next time green-code starts. A chat that is already open keeps its window.

If the server does not offer that window for the model, green-code ignores the choice and keeps the default. The launcher refreshes its saved list of models at most once a day. Run `green-code models` to refresh it at once.

## Rules the model follows

`rules.md` is loaded into every chat, on the machine with Ollama and when you are signed in to a server. It tells the model to:

- read the files it will change and follow the style that is already there
- make the smallest change that does the task, with no dead code and no placeholders
- run the formatter, linter and tests the project has, and never report a check it did not run
- remove what it made only for testing
- keep what the next person or agent needs in files, not in the chat
- end every task that changed files with a hand-off note

The note always has this shape:

```
HAND-OFF
Changed:
- path/to/file: what changed, in one line
Verified:
- the command it ran: what it printed or returned
Not done:
- what is left or was skipped, and why
Next:
- the one step to take next
```

Edit `rules.md` to change the rules. A project's own `AGENTS.md` is loaded too, and the rules tell the model to follow it where the two differ.

The configs also switch on OpenCode's formatters. After the model writes or edits a file, OpenCode runs the formatter for that kind of file if it is installed and the project uses it. `gofmt`, `rustfmt` and `shfmt` need only the command. Python is formatted in any folder when `uv` is installed, and by `ruff` when the project has a Ruff config. `prettier` needs to be a dependency in `package.json`. A kind of file with no formatter on the computer stays as the model wrote it. The formatter works on the whole file, so the first edit to a file that was never formatted changes more lines than the task did.

These are instructions to a model, not a guarantee. Read the diff.

## Use it from another agent

A coding agent such as Claude Code or Codex can give green-code a task and read the result:

```
cd ~/some/project
green-code run "Add a --json flag to report.py and a test for it"
```

- It works in the current folder, runs until the task is done and prints the model's messages. The last message ends with the hand-off note above. Search the output for the line `HAND-OFF`.
- Standard input is not read when a program starts green-code, so an input that stays open cannot make a run wait. To add piped text to the task, put `--stdin` among the words: `git diff | green-code run --stdin "review this"`. Input from a file (`< notes.txt`) is always read, and a person typing at a terminal can pipe without `--stdin`.
- One answer of the model can hold only so much, and a long chat can fill the model's window. When the last answer of a run was cut off that way, the run still ends with status 0, as the engine does. green-code then prints one line on the error output: "The last answer was cut off at its size limit, so this run ended before the work was finished. Ask again for what is left, in smaller steps." Nothing of the cut step was saved, and there is no hand-off note.
- `green-code run --format json "..."` prints JSON events instead of text.
- `green-code run -c "..."` goes on in the last session. `-s ID` goes on in a given one.
- The launcher tells the model server who started it, in the header `X-Green-Code-Agent`: the name in `GREEN_CODE_AGENT` if you set one, `codex`, `gemini` or `claude-code` when one of those started it, `green-code` when its own model did, otherwise `person` or `program`. It is a label for the server's screens and log, not a permission.
- Give it one task with a clear end. The models hold 32,000 to 65,000 tokens, so a task that needs many large files read at once does not fit.
- It edits files and runs commands without asking. Commit your work first, and read the diff when it is done.
- A model that runs in a circle is stopped, and the run says so in one line on the error output. The next section lists the lines.

## When the model runs in a circle

A local model sometimes repeats itself. It runs one command again and again, takes step after step without an end, or thinks the same thought over and over. The engine does not stop that, so green-code counts what one request does and steps in:

| What the model does | What green-code does |
|---|---|
| Runs the same command 3 times in a row and gets the same result each time | Puts a note under the third result. From the fourth time the command is not run, and the model reads that in its place. The tenth stops the model. |
| Runs the same command 6 times in a row, whatever it gives | Puts a note under every result from the sixth. No command is left out. The twentieth stops the model. |
| Reaches step 120 of one request | Puts one note under the next result. From step 150 no command runs, and the model is told to answer in text. A model that still asks for commands at step 153 is stopped. |
| Thinks the same 1 to 8 lines 8 times in a row | Stops the model. |

The same command means the same tool with the same input. A command that fails the same way each time counts as the same result. Any other command in between starts the count again. So does every new request, and every chat has its own count, a subagent's too.

A stopped model ends the request at once. `green-code run` then ends with a status that is not 0 and prints one of these lines on the error output:

```
green-code stopped the model: the same command gave the same result 10 times in a row. The work is not finished.
green-code stopped the model: it ran the same command 20 times in a row. The work is not finished.
green-code stopped the model: it went on asking for commands after the limit of 150 steps. The work is not finished.
green-code stopped the model: its thinking repeated the same lines 8 times in a row. The work is not finished.
```

The same line is written into the chat, so the next request in that chat reads why the last one ended, and a person at the full screen sees it. There is no hand-off note.

Reaching the limit of steps prints this line and does not end the run by itself. A model that then answers in text finishes with status 0:

```
green-code stopped running commands: the model reached the limit of 150 steps for one request. Ask again for what is left.
```

The guard cannot make a job succeed. It turns a run that would go on for an hour into a short one with a named reason. The numbers are in `loop-guard.mjs`.

## Effort: /effort or Ctrl+T

`/effort` opens a list of how much the model thinks before it answers, and Ctrl+T goes to the next one without the list. The name shows next to the model.

| Effort | What it does |
|---|---|
| `low` | No thinking. The answer starts at once. Good for small edits and quick questions, worse on a hard problem. |
| `medium` | A short think first. |
| `high` | A short think, like `medium`. The model does not tell the two apart. |
| `xhigh` | Usually a longer think. |
| `max` | The model decides how long to think, which is about as long as with `xhigh`. This is the default, also when you pick nothing, and every test was run with it. |
| `ultracode` | Thinks like `max` and may also ask Claude for advice. It is only there when you are signed in to a server and Claude Code is installed, see "ultracode" below. |

This was measured on the default model, `qwen4-2bit`, with three runs for each level. One model differs, and the screen says so where you pick: `nemotron-bolt` does not think at any level.

`green-code run --variant low "..."` does the same for a single request. `fast` and `auto` are old names that still work on the command line: `--variant fast` means `low`, and `--variant auto` means `max`.

## ultracode

With the effort `ultracode` the local model still does the work, and it can ask a stronger model for advice while it does. It writes one question, can add up to three files, and gets one written answer back. It makes the edits and runs the checks itself. The stronger model is Claude, through the Claude Code that is installed on your computer, with your own sign-in there.

It is not the ultracode of Claude Code, where many agents work on one task at the same time.

**Who can use it.** A person at the keyboard: in the full screen with `/effort`, Ctrl+T or the Effort row of `/config`, or by typing `green-code run --variant ultracode "..."` in a terminal. When another agent, a program or green-code's own model starts such a run, it works without help and says so in one sentence on the error output. `serve`, `attach` and `run --attach` never have it. The full screen offers it only when it is started plain, or with the options that pick a folder, a chat, a model or an agent. Started any other way, for example with `--prompt`, the option is not there. If `ultracode` was the effort last used, one line says that it is not available in this start.

**What it needs.** It is only there when you are signed in to a server. On the machine that runs the models itself it is off in this version. Claude Code has to be installed on your computer. green-code does not check how it is signed in: if it is signed out, every question fails, and if its account is billed per use, the questions are billed. Without a server sign-in or without Claude Code, `/effort` and `/config` leave the option out, and Ctrl+T goes on to `max`.

**What leaves the computer.** The question and the files it names go to Anthropic and use up your plan. The model writes the question from everything it has read in the chat, so it can hold text from other files, and from your Claude memory notes if you imported them. Nothing filters it. The files have to be inside the folder you started in. Files that git ignores and files with names like `.env` or `*.key` are refused, and all files of one question together can have 60,000 characters. A secret inside an ordinary file can still be sent.

**What Claude can do.** Answer, and nothing else. It runs in an empty folder with its tools switched off, so it cannot read your files, change them or run commands. After 3 minutes a question is given up.

**How often it asks.** There is no limit, not for a task and not for a day. The model decides when to ask. It is told to do small edits alone, to have its plan checked once before a bigger change, and to ask when a check fails twice. When the same command fails a second time, a line under its output reminds it, and again with every third failure after that. `green-code check` is not counted. Only the same question with the same files, asked again in the same task, is answered from memory without a new call.

**With auto-approve off.** The full screen asks you before a question goes out. The question and the names of its files stand in the chat above the box. If you choose "Allow always", it does not ask again until you close green-code. `green-code run` has no screen to ask on, so with auto-approve off it works without help and says so.

**When it is on.** A message says so when you switch it on, and the name stays next to the model. It stays on for the new chats you begin after that. The effort goes back to `max` when green-code starts, when you open an old chat that used it, and when you switch from a model where it is off to one that had it, even if you picked it there a moment ago.

Every call adds a line to `~/.config/green-code/helpers.log`: the time, who was asked, how it ended, the seconds, how many characters went out and came back, and the names of the files. The question itself is not in it, and only your own account can read the file.

The parts are `green-helper.mjs`, `helper-state.mjs` and `helper-watch`, which ends a call that takes too long or whose green-code is gone.

## Venice AI models

green-code can list the models of your own Venice AI account next to its own. It is off until you switch it on, on each computer, and it works both signed in to a server and on the machine that runs Ollama.

1. Make an API key in your Venice AI account.
2. Run `green-code settings venice on`.
3. Run `green-code auth login --provider venice` and paste the key when it asks for it. What you paste is not shown.
4. Start green-code and type `/models`. The Venice models are in the list under "Venice AI".

`green-code models venice` prints their names, and `green-code run --model venice/NAME "..."` uses one for a single request. `green-code settings venice off` takes them out of the list again. `green-code auth logout` removes the key. You can also change "List the models of Venice AI" in `/config`. The choice is kept in `~/.config/green-code/venice` and takes effect the next time green-code starts.

**Who can use them.** A person at a terminal, with the setting on: in the full screen when it is started plain or with the options that pick a folder, a chat, a model or an agent, in `green-code run` without `--attach` and without `--port`, and in `green-code models` and `green-code auth`. When another agent or a program starts green-code, or its output goes into a pipe or a file, the Venice models are not there, and `serve` and `attach` never have them. A start that names one with `--model` and does not get them ends with status 1 and says "Venice models are not available for this start."

A project's own `opencode.json` cannot add a provider or switch Venice on: the launcher repeats the list of providers after it. That fixes the list and nothing more. A project whose config asks for a Venice model in a start that has none gets the engine's error and does not reach Venice. And a project that brings its own plugin is trusted by the engine as code, which no list changes.

**What leaves the computer.** A chat with a Venice model goes from your computer straight to Venice AI: your messages, the files the model reads, the output of the commands it runs, the rules files of the project and your own, and the names and descriptions of imported skills. None of it passes through the model server you are signed in to. Venice bills you for it, and `/usage` shows what a chat has cost so far.

**What stays here.** The text that tells a model about your Claude memory notes (see "Bring in your Claude Code setup") is left out for a Venice model, so it is not told that the notes exist or where they are. Nothing stops a model from reading that folder when you ask it to, or a command from reading any file.

**The key.** The engine keeps it in `~/.local/share/opencode/auth.json`, which only your account can read. green-code never reads it, stores it or sends it anywhere, and it does not go to the model server. Use that store and not a `VENICE_API_KEY` in your shell: every command the model runs inherits what is in the shell. A plain OpenCode on the same computer uses the same file, so a key you gave there is known here too, and still no Venice model is listed before you switch the setting on.

**What you get.** green-code starts on its own model as before. A Venice model is used when you pick it, and a message says so each time you arrive at one. It also comes back when you open an old chat that used one. `ultracode` is not offered on a Venice model, and the sampling settings for the Ollama models are not sent to it.

## The look

Type `/look` or open **Terminal look** in `/config`. Your choice is saved for the next start.

| Look | Default mascot | Brain |
| --- | --- | --- |
| PHOSPHOR (default) | Bold Buddy | Green on black |
| Matrix | Buddy | Falling green characters |
| Blade Runner Amber | Visor | Amber scan lines |
| Cyberpunk Neon | Core | Cyan and magenta pulses |

In `/config`, press Enter on **Mascot style** to keep a particular character across looks. Choose **Theme default** to follow the table again. **Brain art** cycles through Blocks, ASCII and Off. **Reduce motion** freezes the animations. The wider theme list is still available through `/themes`, where the engine's own theme is called `standard`.

The brain uses ordinary terminal cells and true colour. It disappears first as the window shrinks. The mascot sits next to the greeting, model and folder, switches to a smaller drawing on narrow screens and disappears on very short screens.

You type on a cable. A small mascot holds it, it runs under your words, it lights up once you have typed something, and a signal travels along it while the model works. The face changes while the model thinks or writes a file, when a step fails and when an answer is done. Under the cable are the agent and the effort on the left, the model and where it runs on the right, and below them the keys. **Typing area** in `/config` switches between `cable` and `classic`, the box the engine draws itself, with the face at its right end. **Face in the prompt box** takes the mascot off the cable.

Under the typing area is a status line. While a request runs it starts with what the request is doing and for how long: `waiting for the model · 25 s`, `thinking · 12 s`, `writing`, `running bash · 4 s`. It is one line that changes in place, and nothing is added to the chat. After that come the share of the model's window the chat holds (`ctx 12%`), how fast the model wrote (`114 tok/s`), the tokens it wrote in this chat (`3.2K out`), the git branch with `✓` for a clean folder or `●` for changed files, the time and the folder. The agent, the model and the effort are in the row above it. On a narrow screen the parts give way in this order: folder, time, branch, tokens, speed.

The speed is that of the newest answer that took three seconds or more to write, thinking included, from its first word to its last. Waiting for the first word and the run of a command do not count, and a shorter answer is too short to time: over one second the engine's own time stamps can be a third off. Against a stand-in that sends words at a known pace the figure was within one in a hundred.

**Status line** in `/config` switches the row off. With it on, the row of the keys no longer shows the folder and the window share a second time. Git is asked whether the folder is clean every ten seconds at most and after each answer, never before the screen is drawn. It is asked without its optional locks, so a commit the model makes in the same moment is not disturbed, and a folder that is slow to read is asked less and less often.

When you close a chat, two lines stay in the terminal: the chat's title and the command that opens it again, `green-code -s` with the chat's id.

When other agents are attached, their badges and names share a line on the home screen. A chat shows them in the sidebar or along the bottom if the terminal is narrow.

The greeting uses the name you signed in with. It is saved in `~/.config/green-code` when you sign in and removed when you sign out. If you signed in before green-code had the greeting, it has no name until you sign in again.

All of this shows only in the full screen view. `green-code run` does not load it, and its output stays the same.

Every `green-code run`, `green-code attach` and full screen start leaves a small note in `~/.config/green-code/attached`, so the screen can show who is using green-code on this computer. The file is named after the process number and holds two lines: the name of who started it, as in "Use it from another agent", and `run`, `screen` or `attach`. It says nothing about the task, only your own account can read it, and once more than 20 have piled up, the next start removes the old ones.

## The browser: /chrome

Type `/chrome` inside green-code to give the model a browser. It can then open pages, read them, click and fill in forms. Type `/chrome` again to take the browser away.

The browser tools are off when green-code starts, because their descriptions take about 4,500 tokens of the model's context for as long as they are on. On a model with a context of 32768 that is a seventh of everything it can hold.

The browser is a separate Chrome with an empty profile. It is not your own Chrome and it has none of your sign-ins. The model reads a page as text, so it works with models that cannot see pictures.

What it needs:

- Node.js, for the `npx` command. The tools are [chrome-devtools-mcp](https://github.com/ChromeDevTools/chrome-devtools-mcp) 1.9.0, fetched by `npx` the first time.
- Chrome. On a Mac the installed Chrome is found by itself. On Linux, or on Windows inside WSL, download one into green-code's own folder once:

  ```
  npx -y @puppeteer/browsers install chrome@stable --path ~/.local/share/green-code/chrome
  ```

Three settings, as environment variables: `GREEN_CODE_CHROME` is the path of another Chrome to use. `GREEN_CODE_CHROME_HEADLESS=1` runs it without a window, which is also what happens on a Linux machine with no screen. `GREEN_CODE_CHROME_KEEP=1` keeps one profile between runs, so sign-ins you make in that Chrome stay.

`/chrome` works in the full screen app. `green-code run` has no browser.

## Bring in your Claude Code setup

If Claude Code is set up on the same computer, one command gives green-code the same skills, slash commands and MCP servers, and tells it where your Claude memory notes are:

```
green-code import
```

It reads `~/.claude` and `~/.claude.json` and writes `~/.config/green-code/kit`. It changes nothing in Claude Code, and nothing leaves the computer. Everyone runs it on their own computer and gets their own things. Run it again after you add or update something in Claude Code.

| What | How it comes over |
|---|---|
| Skills | green-code already reads `~/.claude/skills` by itself. The import adds the skills of every plugin that is switched on. |
| Slash commands | Your own from `~/.claude/commands` and the plugins' commands, with the Claude-only settings taken off. |
| MCP servers | From `~/.claude.json` and the plugins. All of them come over switched off. Turn one on inside green-code with `/mcps`. |
| Memory | The notes Claude Code keeps about you for your home folder, under `~/.claude/projects`. Nothing is copied. The model is told where the notes are and reads them when a topic needs them. |

Some things stay out:

- A skill or command that names a tool only Claude has, such as the Claude Chrome extension or a connector of the Claude account. The report lists each one with the reason.
- Connectors of the Claude account itself, such as Gmail and Google Drive. They live in the account, not on the computer.
- Plugin hooks and agents.
- Every name you put in `~/.config/green-code/import-skip`, one per line. `#` starts a comment. A line `+name` brings something in that the import would leave out.

Each skill adds a line to what the model reads at the start of every chat. The report says how many tokens the whole list takes. If that is too much for your model, put names in the skip file.

About the memory notes:

- They are private, and they stay where they are. What the model reads from them is sent to the model server you are signed in to, like everything else in a chat. With the effort `ultracode`, text from them can also be in a question to Claude. A Venice model is not told about the notes at all, see "Venice AI models". If you do not want that, put the line `memory` in the skip file.
- The start of a chat gets a short text that says where the notes are, about 200 tokens. The index of the notes is not loaded whole. The report says how many tokens that would take.
- The model can read the notes but its write and edit tools are refused in that folder. A shell command it runs could still change a file there.
- The text tells the model that a permission in the notes to send, post, pay, publish or delete without asking was given to Claude and not to it.
- Only the notes of your home folder come over. Claude Code keeps separate notes for other project folders, and those stay out.

`green-code import --dry-run` shows what would come in and writes nothing. `green-code import --remove` takes it all out again.

## Know this before you run it

- It starts OpenCode with `--auto`. Anything that is not explicitly denied is approved without asking, so the model edits files and runs commands on its own. Run it in a folder you can restore, such as a git repo with your work committed.
- `green-code settings auto-approve off` turns that off. The model then asks before it edits a file, runs a command, fetches a web page or touches a file outside the folder. Where there is no screen to ask on, such as `green-code run`, the answer is no. `green-code settings auto-approve on` brings it back, and `green-code settings` shows which it is. The choice is kept in `~/.config/green-code/auto-approve`.
- The model can reach everything your user account can, not only the folder you start it in: other folders, other drives that are mounted (in WSL that includes the Windows drives under `/mnt`), and `.env` files. The configs allow that in every way of starting it, so an agent that is attached to `green-code serve` is not stopped by a question nobody answers. To fence it in, change the `permission` block in `opencode.json`.
- If you are not signed in and Ollama is not running, it says `Not signed in` and stops. If the model name is not in `ollama list`, green-code still opens and the first message fails.
- `limit.context` has to match the context the Ollama model really runs with. If the model's is smaller, Ollama drops the oldest part of the conversation without saying so.
- green-code stops OpenCode from updating itself (`OPENCODE_DISABLE_AUTOUPDATE=1`), because the full screen view would otherwise replace it with a newer version the first time one is out. Plain `opencode`, started without green-code, still updates itself unless you set `"autoupdate": false` in its own config, and green-code uses the same program.
- The look, the panel and `/chrome` are plugins, and an update of the engine underneath can break them. If the screen fails to start after an update, delete the `plugin` line from `tui.json`. Without the plugins nothing switches `ultracode` off again, and no message says that it is on. The same goes for switching off `green-code-config` under Plugins, and for a project whose own `tui.json` switches it off. If the name stands next to the model, press Ctrl+T until it is gone.
- With the effort `ultracode`, questions and files from your project go to Anthropic and use up your Claude plan. The model writes the questions itself, from everything it has read in the chat, and there is no limit on how many. It is off until you switch it on, see "ultracode".
- With the `venice` setting on and a Venice model picked, the whole chat goes to Venice AI and is paid for there: your messages, the files the model reads and the output of its commands. It is off until you switch it on, and green-code still starts on its own model, see "Venice AI models".
- With `/chrome` on, the model can open any address on the internet and act on what it reads there. A page can hold text written to steer a model. Turn the browser off when you do not need it.
- An imported command runs with `--auto` like everything else. Keep commands that send mail, spend money or price a job out of the import with the skip file.
