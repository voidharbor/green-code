# green-code

A bash launcher and a set of config files for OpenCode 1.18.34. It runs local models, on the machine that has Ollama or through a sign-in server. `README.md` explains every file.

## Check a change

```
bash tests/run.sh
```

It needs Python 3 and ends with the number of checks that passed and failed. All of them must pass.

`green-code` and `install.sh` must also run on bash 3.2, the version macOS ships. To check that, point the tests at a bash 3.2:

```
TEST_BASH=/path/to/bash-3.2 bash tests/run.sh
```

## Rules for this repo

- `green-code` and `install.sh` use bash 3.2 only: no associative arrays, no `${var,,}`, no `mapfile`, no `read -t 0`.
- The server is not trusted with code. It sends a plain list of model names and context sizes. `make_config` in `green-code` checks the list and writes the OpenCode config itself. Never save a config, plugin, command or instruction text that came from the server.
- Three things hold the same config and change together: `make_config` in `green-code` (signed in), the `config()` helper at the top of `tests/run.sh`, and `opencode.json` (the machine that runs Ollama).
- One answer may hold at most `output` tokens, thinking included. The engine ends a turn that reaches the limit as if it were finished, so the number is 32000, the most the engine ever asks for whatever the config says. What really ends a long answer is then the room left in the model's window. Each model also names its whole window as `input`, and `compaction.reserved` says how far below a full window the engine starts to shorten a chat. Without `input` the engine holds the whole answer limit back and shortens a chat at half the window. `compaction.reserved` applies to every provider, so also to a Venice model that names its own input limit. After a change to any of these numbers run `python3 tests/limit-engine.py`, which shows them at work on the real engine.
- The engine ends a run whose last answer was cut off with status 0. So `local-sampling.mjs` says it in one line on the error output, only in a run (`launch()` hands the engine its own process number in `GREEN_CODE_RUN`), never in the full screen, which draws on that output. The sentence is pinned in `tests/limit-engine.py`.
- A model that runs in a circle is stopped by `local-sampling.mjs`, on the count in `loop-guard.mjs`. That file holds the numbers, the notes the model reads and the lines a run prints, and the README repeats them. The engine's own `steps` setting stops nothing: it adds a text for the model and still runs every command, so the limit of steps is kept here. `local-sampling.mjs` must load without `loop-guard.mjs`, because it also keeps the notes from a hosted model, and `copy_look_files` in `green-code` copies the guard first. Programs read the lines, which are pinned in `tests/loop-guard.test.mjs`. After a change to either file run `python3 tests/guard-engine.py`: it plays circles to the real engine and takes about five minutes.
- A window of a model is an entry named MODEL-LABEL, such as `qwen4-2bit-64k`. The server lists each model once, with the window it serves. For the default model `make_config` writes the windows a person can pick: the model's own entry starts a chat with at most 131072 tokens, and a 64k entry and an entry for the server's whole window carry the model itself as their `id`, so picking one loads nothing on the server and only moves the point where the chat is shortened. No entry is larger than the window the server serves, and the two numbers are in `make_config` alone. A name the server lists itself is left to the server. The window a person picked (the settings file `context`, a label such as `64k`) reaches the engine as `"model"` in `OPENCODE_CONFIG_CONTENT` (`pin_providers`), and only when the config in use holds that entry, because the engine ends on a model it does not know. The caller's words are never changed for it: a model the caller names still wins, and a continued chat keeps the model it began on.
- Secrets never go on a command line. The launcher hands them to curl through files in a private work folder.
- The sign-in token never goes into the engine's environment either: the config names its file (`{file:./token}`), because every command the model runs inherits the environment.
- Sentences the launcher prints are pinned by `tests/run.sh` and read by programs as well as people. Change the test in the same commit.
- Other agents start `green-code run` and read what it prints. Nothing decorative goes to its output, and nothing may slow its start.
- `green-code run` must never wait on an input nobody writes to. Started by a program it reads standard input only from a file or with `--stdin`. The engine alone would wait forever on an input that stays open.
- Only `launch()` decides whether the model may ask a stronger model (ultracode): for a person at a terminal who is signed in, never for a start by an agent or a program, never on the computer that serves the model. It hands the permission over as its own process number and drops whatever came in through the environment. No key or login of another service is stored or passed on.
- The full screen gets that permission only with the options `plain_screen` lists, and only while the screen config names `green-config.tsx`. An option that is not on the list is a no, so read what a new engine option does before adding it. A run gets it only when it asks with `--variant ultracode`, has no `--attach` and no `--port`, and auto-approve is on.
- Another provider's models (the `venice` setting) are listed only when `launch()` says so: the setting is on and the start comes from a person at a terminal, for the full screen with plain options, a run without `--attach` or `--port`, `models`, `auth` and `providers`. Never for an agent, a program or any other engine command. A start that names such a model and does not get them ends with status 1; it never goes on with another model. green-code never reads, stores or passes the key, and writes no provider block for it.
- A project's own `opencode.json`, in its folder or its `.opencode` folder, is read after green-code's config and could name any provider that has a key on the computer. So `launch()` repeats the list of providers in `OPENCODE_CONFIG_CONTENT`, which the engine reads last, before every start of the engine (`pin_providers`). Whatever a caller put in that variable is replaced. A new way to start the engine must call it too.
- `rules.md` is read by the model in every chat. Keep it short: each line costs context on a small model. `check-rule.md` is added to it only while the project-check setting is on, and the same goes for its length.
- Only `launch()` names a provider whose models are listed next to green-code's own, and the only one is Venice AI, from the person's own setting. A name that came in through the environment is dropped first, and the server can name none. green-code never reads, stores or passes on the key of another service. A model that is not green-code's own is never sent the text about the person's Claude memory notes (`local-sampling.mjs`).
- The repo is public. No server addresses, names of people, personal paths or business details in any file or commit message.
- Commits: one line that says what changed. Stage files by name.
