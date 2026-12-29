#!/usr/bin/env bash
# Drives the real launcher against a fake server. Needs python3, installs nothing.
# To try the launcher with another bash: TEST_BASH=/bin/bash bash tests/run.sh
set -uo pipefail

repo=$(CDPATH='' cd -P -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
shell=${TEST_BASH:-$(command -v bash)}
box=$(mktemp -d "${TMPDIR:-/tmp}/green-code-tests.XXXXXX")
control=$box/control
settings=$box/home/.config/green-code
record=$box/opencode-call
launcher=$box/bin/green-code
server_pid=
passed=0
failed=0
out=
requests=
rc=0

stop_server() {
    if [[ -n $server_pid ]]; then
        kill "$server_pid" 2>/dev/null
        wait "$server_pid" 2>/dev/null
        server_pid=
    fi
}
trap 'stop_server; rm -rf -- "$box"' EXIT
trap 'exit 130' INT TERM HUP

mkdir -p "$box/home" "$box/tmp" "$box/bin" "$box/project" "$control"
# Through a link, the way the README installs it.
ln -s "$repo/green-code" "$launcher"

cat > "$box/bin/opencode" <<'EOF'
#!/usr/bin/env bash
echo "user: ${GREEN_CODE_USER-none}" > "${OPENCODE_RECORD:?}-user"
echo "own title off: ${OPENCODE_DISABLE_TERMINAL_TITLE-no}, kept off for the person: ${GREEN_CODE_NO_TITLE-no}" > "${OPENCODE_RECORD:?}-title"
echo "attached: ${GREEN_CODE_ATTACHED-none}" > "${OPENCODE_RECORD:?}-attached"
{
    echo "args:$(printf ' [%s]' "$@")"
    echo "token: ${GREEN_CODE_TOKEN-none}"
    echo "config: ${OPENCODE_CONFIG-none}"
    echo "tui: ${OPENCODE_TUI_CONFIG-none}"
    echo "home: ${GREEN_CODE_HOME-none}"
    echo "kit: ${OPENCODE_CONFIG_DIR-none}"
    echo "agent: ${GREEN_CODE_AGENT-none}"
    echo "permission: ${OPENCODE_PERMISSION-none}"
    echo "umask: $(umask)"
} > "$OPENCODE_RECORD"
# What its standard input is, without reading it: reading could wait forever.
if [[ -t 0 ]]; then
    kind=terminal
elif [[ /dev/fd/0 -ef /dev/null ]]; then
    kind=nothing
elif [[ -p /dev/fd/0 ]]; then
    kind=pipe
elif [[ -f /dev/fd/0 ]]; then
    kind=file
else
    kind=other
fi
# Some tests start it without a place to record. Those must leave nothing behind.
[[ -z ${OPENCODE_RECORD:-} ]] || echo "$kind" > "$OPENCODE_RECORD-input"
[[ -z ${OPENCODE_RECORD:-} ]] || echo "${OPENCODE_DISABLE_AUTOUPDATE-unset}" > "$OPENCODE_RECORD-update"
[[ -z ${OPENCODE_RECORD:-} ]] || echo "${GREEN_CODE_MEMORY-unset}" > "$OPENCODE_RECORD-memory"
[[ -z ${OPENCODE_RECORD:-} ]] || echo "${GREEN_CODE_CHECK_RULE-unset}" > "$OPENCODE_RECORD-check"
[[ -z ${OPENCODE_RECORD:-} ]] || echo "${GREEN_CODE_VENICE-unset}" > "$OPENCODE_RECORD-venice"
[[ -z ${OPENCODE_RECORD:-} ]] || echo "${OPENCODE_CONFIG_CONTENT-unset}" > "$OPENCODE_RECORD-pin"
# A run says when its last answer was cut off: yes only when the number is its own.
if [[ -n ${OPENCODE_RECORD:-} ]]; then
    run=${GREEN_CODE_RUN-unset}
    [[ $run != "$$" ]] || run=yes
    echo "$run" > "$OPENCODE_RECORD-run"
fi
# Whether it may ask a stronger model: yes only when the number is its own.
if [[ -n ${OPENCODE_RECORD:-} ]]; then
    ultra=${GREEN_CODE_ULTRA-unset}
    [[ $ultra != "$$" ]] || ultra=yes
    echo "ultra: $ultra helpers: ${GREEN_CODE_HELPERS-unset} claude: ${GREEN_CODE_HELPER_CLAUDE-unset}" > "$OPENCODE_RECORD-ultra"
fi
EOF
chmod +x "$box/bin/opencode"

# config DEFAULT [NAME CONTEXT ...]: the config the launcher should write.
config() {
    # shellcheck disable=SC2016
    python3 -c '
import json, sys
server, default, models = sys.argv[1], sys.argv[2], sys.argv[3:]
def entry(name, context, served=None):
    made = {"id": served} if served else {}
    made.update({"name": name, "tool_call": True, "reasoning": True, "temperature": True,
                 "limit": {"context": context, "input": context, "output": 32000},
                 "variants": {"low": {"reasoningEffort": "none"}, "medium": {"reasoningEffort": "minimal"}, "high": {"reasoningEffort": "low"}, "xhigh": {"reasoningEffort": "high"}, "max": {}, "ultracode": {}}})
    return made
windows = dict(zip(models[::2], map(int, models[1::2])))
entries = {name: entry(name, context) for name, context in windows.items()}
# The default model starts with at most 131072 tokens. A smaller window and the whole one
# the server serves are entries of their own, which ask the server for the model itself.
served = windows.get(default, 0)
entries[default] = entry(default, min(served, 131072))
for window in (65536, served):
    label = "%dk" % (window // 1024)
    if (window < served or window > 131072) and default + "-" + label not in entries:
        entries[default + "-" + label] = entry(default + " " + label, window, default)
print(json.dumps({
    "$schema": "https://opencode.ai/config.json",
    "plugin": ["./local-sampling.mjs", "./green-helper.mjs"],
    "instructions": ["{env:GREEN_CODE_HOME}/rules.md", "{env:GREEN_CODE_CHECK_RULE}"],
    "formatter": {},
    "permission": {"external_directory": "allow", "read": "allow"},
    "compaction": {"reserved": 8192},
    "mcp": {"chrome": {"type": "local", "command": ["{env:GREEN_CODE_HOME}/browser-mcp"],
                       "enabled": False, "timeout": 120000}},
    "enabled_providers": ["deepthought", "{env:GREEN_CODE_VENICE}"],
    "model": "deepthought/" + default,
    "provider": {"deepthought": {
        "name": "Deep Thought",
        "npm": "@ai-sdk/openai-compatible",
        "options": {"baseURL": server + "/v1", "apiKey": "{file:./token}",
                    "headers": {"X-Green-Code-Agent": "{env:GREEN_CODE_AGENT}"}},
        "models": entries,
    }},
}))' "$server" "$@"
}
printf 'default small\nsmall 65536\nBig_1.5:q3-x 32768\n' > "$control/models"

# New for each run, so nothing else on this computer can have it on its command line.
password="correct horse $RANDOM$RANDOM battery"
printf '%s' "$password" > "$control/password"

python3 "$repo/tests/fake-server.py" "$control" &
server_pid=$!
tries=0
until [[ -s $control/port ]]; do
    tries=$((tries + 1))
    if [[ $tries -gt 100 ]]; then
        echo 'The fake server did not start.'
        exit 1
    fi
    sleep 0.1
done
server=http://127.0.0.1:$(cat "$control/port")
# The fake server hangs up without an answer here. A closed port can take the full
# time limit on some machines, so only the last test uses a server that is really down.
nothing=$server/hang-up
local_url=$nothing

in_box() {
    env -i HOME="$box/home" PATH="$box/bin:$PATH" TMPDIR="$box/tmp" LANG="${LANG:-C}" \
        TERM="${TERM:-dumb}" GREEN_CODE_LOCAL_URL="$local_url" OPENCODE_RECORD="$record" \
        GIT_CEILING_DIRECTORIES="$box" "$@"
}

# launch TYPED [ARG ...]: runs the launcher with TYPED as its input.
launch() {
    local typed=$1
    shift
    rm -f "$record"
    out=$(cd "$box/project" && printf '%s' "$typed" | in_box "$shell" "$launcher" "$@" 2>&1)
    rc=$?
    check_clean "$*"
}

pass() { passed=$((passed + 1)); }
fail() {
    failed=$((failed + 1))
    printf 'FAILED: %s\n' "$1"
    shift
    [[ $# -eq 0 ]] || printf '    %s\n' "$@"
}
same() { if [[ $2 == "$3" ]]; then pass; else fail "$1" "expected: $2" "got:      $3"; fi; }
has() { if [[ $3 == *"$2"* ]]; then pass; else fail "$1" "looked for: $2" "in: ${3:0:500}"; fi; }
lacks() { if [[ $3 != *"$2"* ]]; then pass; else fail "$1" "should not hold: $2" "in: ${3:0:500}"; fi; }
check_clean() { same "no temporary files left after: $1" '' "$(ls -A "$box/tmp")"; }
# stat takes different options on macOS and Linux.
# shellcheck disable=SC2012
mode() { ls -ld "$1" | cut -c1-10; }
recorded() { cat "$record" 2>/dev/null || echo 'opencode was not started'; }
# Read and written again by a strict JSON reader, so it fails if the file is not JSON.
saved_config() { python3 -c 'import json, sys; print(json.dumps(json.load(sys.stdin)))' < "$settings/opencode.json" 2>&1; }
last_request() { tail -n 1 "$control/requests"; }
not_started() { same "$1" 'opencode was not started' "$(recorded)"; }
wait_for_request() {
    local tries=0
    until grep -q -F "$1" "$control/requests"; do
        tries=$((tries + 1))
        [[ $tries -le 100 ]] || return 1
        sleep 0.1
    done
}

echo 'Not signed in'
launch ''
same 'start: status' 1 "$rc"
same 'start: message' 'Not signed in. Run: green-code login' "$out"
not_started 'start: opencode stays closed'
launch '' whoami
same 'whoami' 'Not signed in.' "$out"
launch '' logout
same 'logout' '0 Not signed in.' "$rc $out"
launch '' login
same 'no server address: status' 1 "$rc"
has 'no server address: says so' 'No server address is known yet' "$out"
has 'no server address: says how' 'green-code login https://' "$out"
for word in help -h --help; do
    launch '' "$word"
    has "$word: usage" 'green-code login [SERVER-URL]' "$out"
    has "$word: passes the rest on" 'Everything else is passed straight to the engine underneath: run, --format json, -c,
--session and --attach work as usual. Those engine commands take --help, for example:
green-code run --help' "$out"
    lacks "$word: does not name OpenCode" 'OpenCode' "$out"
    has "$word: effort" '/effort or Ctrl+T switches the effort' "$out"
    has "$word: the efforts by name" 'low, medium, high, xhigh or max' "$out"
    has "$word: the old names of the efforts" 'The old names fast and auto still work' "$out"
    has "$word: for agents" 'green-code run --format json "TASK"' "$out"
    has "$word: project check" 'green-code check ["TASK"]       check a change against the project' "$out"
    has "$word: project check for agents" 'green-code check --json ["TASK"]       check the change and report coverage as JSON' "$out"
    has "$word: hand-off note" 'starts with the line HAND-OFF' "$out"
    has "$word: standard input" 'some-command | green-code run --stdin "explain this"' "$out"
    has "$word: settings" 'green-code settings auto-approve on|off' "$out"
    has "$word: project-check and context settings" '  green-code settings project-check on|off
                                  on: after its edits the model runs
                                  green-code check on its own change.
                                  That is what you get when nothing is
                                  set. off: it does not
  green-code settings context default|64k|256k
                                  the window new chats use, if the server
                                  offers it. default is what you get when
                                  nothing is set' "$out"
    has "$word: venice setting" 'green-code settings venice on|off' "$out"
    has "$word: how to add the Venice key" 'green-code auth login --provider venice' "$out"
    has "$word: Venice is for a person" 'A start by a program that names one ends with status 1 and says so.' "${out//$'\n'/ }"
    has "$word: project-check result" 'Unless project-check is off, it runs green-code check on its change first and lists the result under Verified.' "${out//$'\n'/ }"
    not_started "$word: opencode stays closed"
done
: > "$control/requests"
for word in --help -h help; do
    launch '' check "$word"
    same "check $word" '0 green-code check ["TASK"] [--json] [--model NAME] [--diff FILE | --base REV]
                 [--max-seconds N] [--part-tokens N] [--estimate]

Check the working tree against HEAD, including new files that git does not ignore.
  TASK             what the change is meant to do
  --json           print all verified lines and coverage as one JSON object
  --model NAME     use a model from green-code models
  --diff FILE      check a unified diff without applying it
  --base REV       compare with this revision instead of HEAD
  --max-seconds N  stop starting parts after N seconds, then stop waiting for answers
  --part-tokens N  use parts of 2000 to 60000 tokens
  --estimate       show the part count and time without asking the model' "$rc $out"
    not_started "check $word: opencode stays closed"
done
for words in '--wrong' '--base HEAD --diff patch' '--part-tokens 1999' '--part-tokens 60001' '--max-seconds -1'; do
    # shellcheck disable=SC2086
    launch '' check $words
    same "check $words" '2 Use green-code check --help to see the options.' "$rc $out"
done
same 'check help and wrong options make no requests' '' "$(cat "$control/requests")"
launch '' run --help
same 'run --help when signed out: goes to opencode' 'args: [run] [--auto] [--help]' "$(recorded | head -n 1)"
launch '' session list -h
same '-h on another command when signed out' 'args: [session] [list] [-h]' "$(recorded | head -n 1)"
for word in login logout whoami settings; do
    launch '' "$word" --help
    same "$word --help: status" 0 "$rc"
    has "$word --help: prints the help" 'green-code login [SERVER-URL]' "$out"
    not_started "$word --help: opencode stays closed"
done

echo 'Local way'
local_url=$server
local_env="token: none
config: $repo/opencode.json
tui: $repo/tui.json
home: $repo
kit: none
agent: program
permission: none
umask: $(umask)"
launch ''
same 'start' "args: [--auto]
$local_env" "$(recorded)"
launch '' run 'fix the test' --model x
same 'run' "args: [run] [--auto] [fix the test] [--model] [x]
$local_env" "$(recorded)"
# A window a person picked is named here too, from the config in the green-code folder. Its
# default model, and the largest window that config holds for it:
python3 - "$repo" <<'PYTHON' > "$box/family"
import json, sys
config = json.load(open(sys.argv[1] + "/opencode.json"))
default = config["model"].split("/", 1)[1]
models = config["provider"]["ollama"]["models"]
family = [name for name, model in models.items() if name == default or model.get("id") == default]
print(default, max(models[name]["limit"]["context"] for name in family))
PYTHON
read -r family_default family_served < "$box/family"
mkdir -p "$settings"
printf '64k\n' > "$settings/context"
launch '' run hello
same 'local way, context 64k: a new chat starts on that entry' \
    "{\"enabled_providers\": [\"ollama\"], \"model\": \"ollama/$family_default-64k\"}" "$(cat "$record-pin")"
# The usual window is the model itself, and a window this config does not hold is not named.
for label in 128k 256k; do
    printf '%s\n' "$label" > "$settings/context"
    launch '' run hello
    same "local way, context $label: nothing is named" '{"enabled_providers": ["ollama"]}' "$(cat "$record-pin")"
done
rm -rf "$settings" "$record-pin"

echo 'Who started it'
# agent_seen [NAME=VALUE ...]: the name the launcher passes on when started that way.
agent_seen() {
    rm -f "$record"
    (cd "$box/project" && in_box "$@" "$shell" "$launcher" run x < /dev/null > /dev/null 2>&1)
    recorded | sed -n 's/^agent: //p'
}
same 'no hint and no terminal' 'program' "$(agent_seen)"
same 'a coding agent that marks what it starts' 'claude-code' "$(agent_seen AI_AGENT=claude-code_2-1-358_agent)"
same 'a name the caller set wins' 'my-bot' "$(agent_seen AI_AGENT=claude-code_2-1-358_agent CODEX_THREAD_ID=t1 GREEN_CODE_AGENT=My-Bot)"
same 'Codex marks what it starts' 'codex' "$(agent_seen CODEX_THREAD_ID=019b-thread)"
same 'Codex started by Claude Code is Codex' 'codex' "$(agent_seen AI_AGENT=claude-code_2-1-358_agent CODEX_THREAD_ID=019b-thread)"
same 'Gemini marks what it starts' 'gemini' "$(agent_seen GEMINI_CLI=1)"
same 'the model of green-code itself' 'green-code' "$(agent_seen OPENCODE=1 GREEN_CODE_HOME=/somewhere GREEN_CODE_AGENT=claude-code AI_AGENT=claude-code_2-1-358_agent)"
same 'the model of a plain OpenCode' 'opencode' "$(agent_seen OPENCODE=1 AI_AGENT=claude-code_2-1-358_agent)"
same 'only letters, digits, dot, dash' 'ab.c-dx' "$(agent_seen GREEN_CODE_AGENT='A b"./c-d: {x}*')"
same 'at most 32 characters' 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' "$(agent_seen GREEN_CODE_AGENT=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa)"
same 'a name with nothing usable in it' 'program' "$(agent_seen GREEN_CODE_AGENT='!!!')"
rm -f "$record"
(cd "$box/project" && in_box GREEN_CODE_TOKEN=left-over "$shell" "$launcher" run hello < /dev/null > /dev/null 2>&1)
has 'not signed in: a token inherited from the caller is dropped' 'token: none' "$(recorded)"

echo 'The engine must not update itself'
update_seen() { cat "$record-update" 2>/dev/null || echo 'opencode was not started'; }
for words in '' 'run hello' serve 'attach http://127.0.0.1:4096' models 'session list' "$box/project" '--continue'; do
    rm -f "$record-update"
    # shellcheck disable=SC2086
    launch '' $words
    same "updates are off for: green-code $words" 1 "$(update_seen)"
done
rm -f "$record-update"

echo 'Instructions cannot be slipped in through the environment'
memory_seen() { cat "$record-memory" 2>/dev/null || echo 'opencode was not started'; }
for words in '' 'run hello' serve 'attach http://127.0.0.1:4096' 'session list'; do
    rm -f "$record" "$record-memory"
    # shellcheck disable=SC2086
    (cd "$box/project" && in_box GREEN_CODE_MEMORY=/etc/hostname "$shell" "$launcher" $words < /dev/null > /dev/null 2>&1)
    same "a file named from outside is dropped for: green-code $words" 'unset' "$(memory_seen)"
done
rm -f "$record-memory"

echo 'Only a run tells its caller that an answer was cut off'
run_seen() { cat "$record-run" 2>/dev/null || echo 'opencode was not started'; }
for words in 'run hello' 'run --format json hello' 'run --variant fast -- hello'; do
    rm -f "$record" "$record-run"
    # shellcheck disable=SC2086
    (cd "$box/project" && in_box GREEN_CODE_RUN=1 "$shell" "$launcher" $words < /dev/null > /dev/null 2>&1)
    same "the engine is told that it is a run for: green-code $words" 'yes' "$(run_seen)"
done
# The full screen draws on the same output, and a server has nobody reading it.
for words in '' serve 'attach http://127.0.0.1:4096' models 'session list' "$box/project"; do
    rm -f "$record" "$record-run"
    # shellcheck disable=SC2086
    (cd "$box/project" && in_box GREEN_CODE_RUN=1 "$shell" "$launcher" $words < /dev/null > /dev/null 2>&1)
    same "and not for: green-code $words" 'unset' "$(run_seen)"
done
rm -f "$record-run"

echo 'Standard input of a run'
input_seen() { cat "$record-input" 2>/dev/null || echo 'opencode was not started'; }
launch 'piped text' run hello
same 'a program that pipes: not read' 'nothing' "$(input_seen)"
same 'a program that pipes: the words are passed on' 'args: [run] [--auto] [hello]' "$(recorded | head -n 1)"
launch 'piped text' run --stdin hello
same '--stdin: read' 'pipe' "$(input_seen)"
same '--stdin: the engine does not get that word' 'args: [run] [--auto] [hello]' "$(recorded | head -n 1)"
launch 'piped text' run hello --stdin --model x
same '--stdin after the task' 'pipe args: [run] [--auto] [hello] [--model] [x]' "$(input_seen) $(recorded | head -n 1)"
launch 'piped text' run
same 'a run with no words' 'nothing args: [run] [--auto]' "$(input_seen) $(recorded | head -n 1)"
printf 'from a file\n' > "$box/task.txt"
rm -f "$record" "$record-input"
(cd "$box/project" && in_box "$shell" "$launcher" run hello < "$box/task.txt" > /dev/null 2>&1)
same 'a file as input is read' 'file' "$(input_seen)"
rm -f "$record" "$record-input"
(cd "$box/project" && in_box "$shell" "$launcher" run hello <&- > /dev/null 2>&1)
same 'no input at all' 'nothing' "$(input_seen)"
# An input that stays open and sends nothing. The engine itself would wait for it forever.
mkfifo "$box/idle"
exec 9<> "$box/idle"
rm -f "$record" "$record-input"
(cd "$box/project" && in_box "$shell" "$launcher" run hello <&9 > /dev/null 2>&1)
exec 9>&-
same 'an input that stays open and silent: not read' 'nothing' "$(input_seen)"
launch 'piped text'
same 'the full screen keeps its input' 'pipe' "$(input_seen)"
launch 'piped text' serve
same 'other commands keep their input' 'pipe' "$(input_seen)"
rm -f "$record-input" "$box/task.txt" "$box/idle"

echo 'The settings'
launch '' settings
same 'settings: when nothing is set' '0 auto-approve  on
project-check  on
context  default
venice  off' "$rc $out"
not_started 'settings: opencode stays closed'
launch '' settings auto-approve off
same 'off: status' 0 "$rc"
not_started 'auto-approve off: opencode stays closed'
has 'off: says what changes' 'auto-approve is off. The model asks before' "$out"
has 'off: says what happens without a screen' 'the answer is no' "$out"
same 'off: saved' 'off' "$(cat "$settings/auto-approve")"
same 'off: file mode' '-rw-------' "$(mode "$settings/auto-approve")"
same 'off: folder mode' 'drwx------' "$(mode "$settings")"
launch '' settings
same 'settings: shows off' 'auto-approve  off
project-check  on
context  default
venice  off' "$out"
not_started 'settings after auto-approve off: opencode stays closed'
launch '' run 'fix the test'
has 'off, run: no --auto' 'args: [run] [fix the test]' "$(recorded)"
has 'off, run: the model has to ask' 'permission: {"edit": "ask", "bash": "ask", "webfetch": "ask", "external_directory": "ask", "ask_stronger_model": "ask"}' "$(recorded)"
launch ''
has 'off, start: no --auto' 'args: []' "$(recorded)"
launch '' settings auto-approve on
has 'on: says so' 'auto-approve is on' "$out"
not_started 'auto-approve on: opencode stays closed'
launch '' run 'fix the test'
has 'on, run: --auto again' 'args: [run] [--auto] [fix the test]' "$(recorded)"
has 'on, run: nothing asks' 'permission: none' "$(recorded)"
launch '' settings auto-approve maybe
same 'a wrong value: status' 1 "$rc"
not_started 'a wrong value: opencode stays closed'
has 'a wrong value: says how' 'It can be on or off.' "$out"
same 'a wrong value: the setting stays' 'on' "$(cat "$settings/auto-approve")"
launch '' settings auto-approve
same 'no value: status' 1 "$rc"
not_started 'no value: opencode stays closed'
launch '' settings colour blue
same 'an unknown setting: status' 1 "$rc"
same 'an unknown setting: message' 'There is no such setting. The settings are auto-approve, project-check, context and venice.' "$out"
not_started 'an unknown setting: opencode stays closed'
if [[ -e $settings/colour ]]; then fail 'an unknown setting was saved'; else pass; fi
rm -rf "$settings"

echo 'The context setting'
context_shown() {
    launch '' settings
    same "settings: shows context $1" "0 auto-approve  on
project-check  on
context  $1
venice  off" "$rc $out"
    not_started 'showing context: opencode stays closed'
}
for label in 1k 0001k 9999k 256k 64k; do
    launch '' settings context "$label"
    same "context $label" "0 context is $label. If this server and model offer that window, new chats use it.
It takes effect the next time green-code starts." "$rc $out"
    not_started "context $label: opencode stays closed"
    same "context $label: saved" "$label" "$(cat "$settings/context")"
    context_shown "$label"
done
same 'context: file mode' '-rw-------' "$(mode "$settings/context")"
same 'context: folder mode' 'drwx------' "$(mode "$settings")"
wrong_context() {
    launch '' settings context "$@"
    same "context $*: wrong usage" '1 Use it like this: green-code settings context 64k
It can be default, or a window such as 64k or 256k.' "$rc $out"
    not_started "context $*: opencode stays closed"
    same "context $*: the setting stays" 64k "$(cat "$settings/context")"
}
wrong_context
wrong_context default extra
for value in '' k 64 64K 64kb -1k 12345k ' 64k' '64k ' $'64k\n256k' on off; do
    wrong_context "$value"
done
launch '' settings context default
same 'context default' '0 context is the default. New chats use the window the server gives the model.
It takes effect the next time green-code starts.' "$rc $out"
not_started 'context default: opencode stays closed'
if [[ -e $settings/context ]]; then fail 'context default left a file'; else pass; fi
context_shown default
for value in '' wrong 64K 12345k '64k ' $'wrong\n64k'; do
    printf '%s' "$value" > "$settings/context"
    context_shown default
done
printf '256k\n64k\n' > "$settings/context"
context_shown 256k
printf '64k' > "$settings/context"
context_shown 64k
rm -rf "$settings"

echo 'The project-check setting'
# check_rule LABEL EXPECTED [NAME=VALUE ...]: what the engine gets on each path.
check_rule() {
    local label=$1 expected=$2 words
    shift 2
    for words in '' 'run hello' serve 'attach http://127.0.0.1:4096' 'session list'; do
        rm -f "$record" "$record-check"
        # shellcheck disable=SC2086
        (cd "$box/project" && in_box "$@" "$shell" "$launcher" $words < /dev/null > /dev/null 2>&1)
        same "$label: green-code $words" "$expected" "$(cat "$record-check" 2>/dev/null || echo 'opencode was not started')"
    done
}
check_rule 'nothing set' "$repo/check-rule.md"
check_rule 'nothing set, caller names a file' "$repo/check-rule.md" GREEN_CODE_CHECK_RULE=/etc/hostname
launch '' settings project-check on
same 'project-check on: status' 0 "$rc"
same 'project-check on: message' 'project-check is on. After its edits the model runs green-code check on its own change,
which can take from 20 seconds to a few minutes. It takes effect the next time green-code starts.' "$out"
not_started 'project-check on: opencode stays closed'
same 'project-check on: saved' on "$(cat "$settings/project-check")"
same 'project-check on: file mode' '-rw-------' "$(mode "$settings/project-check")"
same 'project-check on: folder mode' 'drwx------' "$(mode "$settings")"
launch '' settings
same 'settings: shows project-check on' '0 auto-approve  on
project-check  on
context  default
venice  off' "$rc $out"
not_started 'settings after project-check on: opencode stays closed'
check_rule 'project-check on' "$repo/check-rule.md"
check_rule 'project-check on, caller names a file' "$repo/check-rule.md" GREEN_CODE_CHECK_RULE=/etc/hostname
launch '' run hello
same 'project-check on: run keeps its arguments' 'args: [run] [--auto] [hello]' "$(recorded | head -n 1)"
same 'project-check on: run stays quiet' '' "$out"
for words in 'project-check maybe' project-check; do
    # shellcheck disable=SC2086
    launch '' settings $words
    same "settings $words: status" 1 "$rc"
    same "settings $words: says how" 'Use it like this: green-code settings project-check on
It can be on or off.' "$out"
    same "settings $words: the setting stays" on "$(cat "$settings/project-check")"
    not_started "settings $words: opencode stays closed"
done
launch '' settings project-check off
same 'project-check off: status' 0 "$rc"
same 'project-check off: message' 'project-check is off. The model does not run green-code check by itself.
It takes effect the next time green-code starts.' "$out"
not_started 'project-check off: opencode stays closed'
same 'project-check off: saved' off "$(cat "$settings/project-check")"
launch '' settings
same 'settings: shows project-check off' '0 auto-approve  on
project-check  off
context  default
venice  off' "$rc $out"
not_started 'settings after project-check off: opencode stays closed'
check_rule 'project-check off' unset
check_rule 'project-check off, caller names a file' unset GREEN_CODE_CHECK_RULE=/etc/hostname
for value in ON yes '' OFF $'off\r' 'on ' $'on\noff\n' 'off ' $'off\non\n'; do
    printf '%s' "$value" > "$settings/project-check"
    case $value in
        'off ' | $'off\non\n') expected=off rule=unset ;;
        *) expected=on rule=$repo/check-rule.md ;;
    esac
    check_rule "project-check file holds '$value'" "$rule"
    launch '' settings
    has "settings with '$value'" "project-check  $expected" "$out"
    not_started 'showing project-check: opencode stays closed'
done
rm -f "$record-check"
rm -rf "$settings"

echo 'The venice setting'
# provider LABEL EXPECTED [NAME=VALUE ...]: which other provider the engine is told of on each path.
provider() {
    local label=$1 expected=$2 words
    shift 2
    for words in '' 'run hello' serve 'attach http://127.0.0.1:4096' 'auth login --provider venice' 'models venice'; do
        rm -f "$record" "$record-venice"
        # shellcheck disable=SC2086
        (cd "$box/project" && in_box "$@" "$shell" "$launcher" $words < /dev/null > /dev/null 2>&1)
        same "$label: green-code $words" "$expected" "$(cat "$record-venice" 2>/dev/null || echo 'opencode was not started')"
    done
}
provider 'nothing set' unset
provider 'nothing set, caller names a provider' unset GREEN_CODE_VENICE=opencode
launch '' settings venice on
same 'venice on: status' 0 "$rc"
same 'venice on: message' 'venice is on. The models of your Venice AI account are listed with the others.
A chat with one of them is sent to Venice AI and is paid for there.
They are there when you start green-code yourself at a terminal, never for an agent or a program.
To add your key, once: green-code auth login --provider venice
It takes effect the next time green-code starts.' "$out"
not_started 'venice on: opencode stays closed'
same 'venice on: saved' on "$(cat "$settings/venice")"
same 'venice on: file mode' '-rw-------' "$(mode "$settings/venice")"
same 'venice on: folder mode' 'drwx------' "$(mode "$settings")"
launch '' settings
same 'settings: shows venice on' '0 auto-approve  on
project-check  on
context  default
venice  on' "$rc $out"
not_started 'settings after venice on: opencode stays closed'
# These starts come from a program, so none of them gets it. What a person at a terminal
# gets is checked further down, under 'Who gets the Venice models'.
provider 'venice on, started by a program' unset
provider 'venice on, a program names a provider' unset GREEN_CODE_VENICE=venice
launch '' run hello
same 'venice on: run keeps its arguments' 'args: [run] [--auto] [hello]' "$(recorded | head -n 1)"
same 'venice on: run stays quiet' '' "$out"
same 'not signed in: the list of providers is pinned to the local one' '{"enabled_providers": ["ollama"]}' "$(cat "$record-pin" 2>/dev/null)"
rm -f "$record-pin"
launch '' auth login --provider venice
same 'venice on: the key prompt of the engine is reached as typed' 'args: [auth] [login] [--provider] [venice]' "$(recorded | head -n 1)"
for words in 'venice maybe' venice; do
    # shellcheck disable=SC2086
    launch '' settings $words
    same "settings $words: status" 1 "$rc"
    same "settings $words: says how" 'Use it like this: green-code settings venice on
It can be on or off.' "$out"
    same "settings $words: the setting stays" on "$(cat "$settings/venice")"
    not_started "settings $words: opencode stays closed"
done
launch '' settings venice off
same 'venice off: status' 0 "$rc"
same 'venice off: message' 'venice is off. The models of Venice AI are not listed.
It takes effect the next time green-code starts.' "$out"
not_started 'venice off: opencode stays closed'
same 'venice off: saved' off "$(cat "$settings/venice")"
launch '' settings
same 'settings: shows venice off' '0 auto-approve  on
project-check  on
context  default
venice  off' "$rc $out"
not_started 'settings after venice off: opencode stays closed'
provider 'venice off' unset
provider 'venice off, caller names a provider' unset GREEN_CODE_VENICE=venice
for value in ON yes venice opencode ''; do
    printf '%s' "$value" > "$settings/venice"
    provider "venice file holds '$value'" unset
done
rm -f "$record-venice"
rm -rf "$settings"

launch '' "$box/project"
same 'folder' "args: [--auto] [$box/project]
$local_env" "$(recorded)"
# Where OpenCode's own installer puts it, and not on PATH.
mkdir -p "$box/home/.opencode/bin" "$box/plain"
cp "$box/bin/opencode" "$box/home/.opencode/bin/opencode"
for tool in bash curl mktemp rm cat dirname readlink find mv chmod mkdir stty uname; do
    ln -s "$(command -v "$tool")" "$box/plain/$tool"
done
rm -f "$record"
(cd "$box/project" && env -i HOME="$box/home" PATH="$box/plain" TMPDIR="$box/tmp" \
    GREEN_CODE_LOCAL_URL="$local_url" OPENCODE_RECORD="$record" "$shell" "$launcher" > /dev/null 2>&1)
has 'OpenCode in its own folder is found' 'args: [--auto]' "$(recorded)"
plain_start() {
    rm -f "$record"
    out=$(cd "$box/project" && env -i HOME="$box/home" PATH="$box/plain" TMPDIR="$box/tmp" \
        GREEN_CODE_LOCAL_URL="$local_url" OPENCODE_RECORD="$record" "$shell" "$launcher" 2>&1)
    rc=$?
}
# Where a command sent over ssh does not look.
mkdir -p "$box/home/.local/bin"
mv "$box/home/.opencode/bin/opencode" "$box/home/.local/bin/opencode"
plain_start
has 'OpenCode in ~/.local/bin is found' 'args: [--auto]' "$(recorded)"
mv "$box/home/.local/bin/opencode" "$box/opencode-aside"
plain_start
same 'no OpenCode anywhere: status' 1 "$rc"
has 'no OpenCode anywhere: says so' 'OpenCode was not found.' "$out"
mv "$box/opencode-aside" "$box/home/.opencode/bin/opencode"
rmdir "$box/home/.local/bin" "$box/home/.local"
rm -r "$box/home/.opencode"
launch '' session list
same 'another command' "args: [session] [list]
$local_env" "$(recorded)"
launch '' models
same 'models' "args: [models]
$local_env" "$(recorded)"
launch '' --continue
same 'an option' "args: [--auto] [--continue]
$local_env" "$(recorded)"
local_url=$nothing

echo 'Project check without a sign-in or a git repo'
project=$box/project
mkdir "$project/build"
echo 'hidden generated content' > "$project/build/output"
echo 'An existing line in a file.' > "$project/alpha"
printf '%s\n' '--- a/alpha' '+++ b/alpha' '@@ -1 +1 @@' '-old' '+new' > "$box/change"
chat() {
    : > "$control/requests"
    printf '%s\n' "$1" > "$control/chat"
}
request_count() { awk 'END {print NR}' "$control/requests"; }
chat '[]'
local_url=$server
launch '' check --diff "$box/change"
same 'local check' '0 PROJECT CHECK: 1 of 1 parts read, nothing found' "$rc $out"
not_started 'check never starts the engine'
same 'just one request' 1 "$(request_count)"
has 'local check uses the local model' '"model": "qwen4-2bit"' "$(last_request)"
has 'local check has no token' '"auth": null' "$(last_request)"
has 'outside git, the folder is read' '### FILE alpha' "$(last_request)"
lacks 'outside git, build output stays out' 'hidden generated content' "$(last_request)"
same 'check leaves the file alone' 'An existing line in a file.' "$(cat "$project/alpha")"
cat "$box/change" > "$project/review.patch"
printf '%s\n' '--- /dev/null' '+++ b/.env' '@@ -0,0 +1 @@' '+private marker' >> "$project/review.patch"
chat '[]'
launch '' check --diff review.patch
same 'patch in the project' '0 PROJECT CHECK: 1 of 1 parts read, nothing found' "$rc $out"
lacks 'secret section stays out of both messages' 'private marker' "$(last_request)"
lacks 'the patch is not also project text' '### FILE review.patch' "$(last_request)"
has 'the rest of the supplied patch is checked' '+new' "$(last_request)"
rm "$project/review.patch"
out=$(env -i HOME="$box/home" PATH="$box/plain" "$shell" "$launcher" check 2>&1)
same 'missing python' '1 green-code check needs python3. Install it and try again.' "$? $out"
local_url=$nothing

echo 'Server addresses'
for address in http://example.com ftp://example.com example.com 'http://localhost@example.com' \
    http://127.0.0.1.example.com 'http://localhost:80@example.com' 'https://name:word@example.com' 'https://'; do
    launch "anna
$password
" login "$address"
    same "$address: status" 1 "$rc"
    has "$address: refused" 'cannot be used' "$out"
    lacks "$address: nothing is asked" 'Username' "$out"
done
launch '' login "$nothing"
same 'no answer: status' 1 "$rc"
has 'no answer: message' 'could not be reached' "$out"
lacks 'no answer: nothing is asked' 'Username' "$out"

echo 'First sign-in with an invite code'
chosen='pä ss&word=+%"\x '
launch "newbie
invite-1234
first try here
second try here
short
$chosen
$chosen
" login "$server/"
same 'status' 0 "$rc"
has 'mismatch' 'The two passwords are not the same' "$out"
has 'too short' 'too short' "$out"
has 'signed in' 'Signed in as newbie.' "$out"
has 'what to do next' 'Type green-code to start.' "$out"
lacks 'password is not shown' "$chosen" "$out"
form=$(grep -F new_password "$control/requests" | python3 -c '
import json, sys
print(json.dumps([json.loads(line) for line in sys.stdin], ensure_ascii=False))')
expected=$(python3 -c '
import json, sys
form = {"username": "newbie", "password": "invite-1234", "device": sys.argv[2], "new_password": sys.argv[1]}
print(json.dumps([{"request": "POST /gate/login", "type": "application/x-www-form-urlencoded",
                   "auth": None, "form": form}], ensure_ascii=False))' "$chosen" "$(uname -n)")
same 'the server got the chosen password once, exactly' "$expected" "$form"
same 'server address saved' "$server" "$(cat "$settings/server")"
launch "newbie
$chosen
" login
same 'the chosen password works, with the saved address' 0 "$rc"

echo 'Sign-in that fails'
before=$(cat "$settings/token")
launch 'newbie' login
same 'input ends early: status' 1 "$rc"
has 'input ends early: message' 'Sign-in stopped.' "$out"
same 'input ends early: the old sign-in is still there' "$before" "$(cat "$settings/token")"
launch '' whoami
same 'input ends early: the old sign-in still works' "0 newbie on $server" "$rc $out"
launch $'anna\nwrong password\n' login
same 'wrong password: status' 1 "$rc"
has 'wrong password: message' 'Wrong username or password.' "$out"
launch $'locked\nwhatever else\n' login
same 'too many attempts: status' 1 "$rc"
has 'too many attempts: message' 'too many attempts, try again in 5 minutes' "$out"
launch $'odd\nwhatever else\n' login
same 'bad request: status' 1 "$rc"
has 'bad request: message, without control characters' 'that username has a [31mletter that is not allowed' "$out"
launch $'moved\nwhatever else\n' login
same 'redirect: status' 1 "$rc"
lacks 'redirect: not followed' 'elsewhere' "$(cat "$control/requests")"
launch $'strange\nwhatever else\n' login
same 'not a token: status' 1 "$rc"

echo 'Normal sign-in'
launch "anna
$password
" login "$server"
same 'status' 0 "$rc"
has 'signed in' 'Signed in as anna.' "$out"
lacks 'no complaints' 'models' "$out"
token=$(cat "$settings/token")
same 'token file mode' '-rw-------' "$(mode "$settings/token")"
same 'folder mode' 'drwx------' "$(mode "$settings")"
same 'config' "$(config small small 65536 Big_1.5:q3-x 32768)" "$(saved_config)"
same 'config file mode' '-rw-------' "$(mode "$settings/opencode.json")"
for name in loop-guard.mjs local-sampling.mjs tui.json follow-edits.tsx latest-edit.mjs chrome-toggle.mjs green-look.tsx look-state.mjs buddy.json phosphor.json \
    green-attached.tsx attached-state.mjs agents.json pick-state.mjs model-notes.json green-config.tsx config-state.mjs green-context.tsx context-state.mjs \
    green-helper.mjs helper-state.mjs helper-watch; do
    if cmp -s "$repo/$name" "$settings/$name"; then pass; else fail "$name is copied"; fi
done
same 'nothing else in the folder' 'agents.json attached attached-state.mjs buddy.json chrome-toggle.mjs config-state.mjs context-state.mjs follow-edits.tsx green-attached.tsx green-config.tsx green-context.tsx green-helper.mjs green-look.tsx helper-state.mjs helper-watch latest-edit.mjs local-sampling.mjs look-state.mjs loop-guard.mjs model-notes.json opencode.json phosphor.json pick-state.mjs server token tui.json user ' \
    "$(cd "$settings" && printf '%s ' *)"
python3 - "$settings/tui.json" <<'PYTHON'
import json, sys
plugins = json.load(open(sys.argv[1]))["plugin"]
assert plugins[plugins.index("./green-config.tsx") + 1] == "./green-context.tsx", plugins
PYTHON
same 'the context picker follows the settings plugin' 0 "$?"
launch '' whoami
same 'whoami' "0 anna on $server" "$rc $out"

echo 'Start when signed in'
signed_in_env="token: none
config: $settings/opencode.json
tui: $settings/tui.json
home: $repo
kit: none
agent: program
permission: none
umask: $(umask)"
launch ''
same 'start' "args: [--auto]
$signed_in_env" "$(recorded)"
same 'start prints nothing' '' "$out"
launch '' run 'fix the test'
same 'run' "args: [run] [--auto] [fix the test]
$signed_in_env" "$(recorded)"
same 'signed in: a run gets the project check by default' "$repo/check-rule.md" "$(cat "$record-check")"
launch '' "$box/project"
same 'folder' "args: [--auto] [$box/project]
$signed_in_env" "$(recorded)"
launch '' session list
same 'another command' "args: [session] [list]
$signed_in_env" "$(recorded)"
launch '' logout --help
has 'logout --help when signed in: prints the help' 'green-code login [SERVER-URL]' "$out"
if [[ -s $settings/token ]]; then pass; else fail 'logout --help: still signed in'; fi
launch '' logout now
same 'logout with another word: status' 1 "$rc"
has 'logout with another word: says how' 'Use it like this: green-code logout' "$out"
if [[ -s $settings/token ]]; then pass; else fail 'logout with another word: still signed in'; fi
launch '' whoami please
same 'whoami with another word: status' 1 "$rc"
launch '' run --help
same 'run --help when signed in: goes to opencode' 'args: [run] [--auto] [--help]' "$(recorded | head -n 1)"

echo 'The token stays out of the environment'
rm -f "$record"
(cd "$box/project" && in_box GREEN_CODE_TOKEN=left-over "$shell" "$launcher" run hello < /dev/null > /dev/null 2>&1)
has 'signed in: one inherited from the caller is dropped' 'token: none' "$(recorded)"
# A config saved by an older green-code asks for the token in the environment.
cp "$settings/opencode.json" "$box/config-new"
python3 -c 'import sys
path = sys.argv[1]
text = open(path).read()
assert text.count("{file:./token}") == 1
open(path, "w").write(text.replace("{file:./token}", "{env:GREEN_CODE_TOKEN}"))' "$settings/opencode.json"
launch '' run hello
has 'a config saved by an older green-code still gets the token' "token: $token" "$(recorded)"
cp "$box/config-new" "$settings/opencode.json"
rm "$box/config-new"
launch '' run hello
has 'with the config of today the engine gets none' 'token: none' "$(recorded)"

echo 'Project check with a sign-in'
git -C "$project" init -q
echo 'build/' > "$project/.gitignore"
printf 'one\nKeep the two  spaces here.\nLast line for the reader.\n' > "$project/alpha"
printf 'before\n' > "$project/beta"
printf 'removed later\n' > "$project/old"
echo 'beta filter=demo diff=demo' > "$project/.gitattributes"
git -C "$project" add .
git -C "$project" -c user.name=test -c user.email=test@example.com -c commit.gpgsign=false commit -qm start
chat '[]'
launch '' check
same 'no change' '0 PROJECT CHECK: no change to check' "$rc $out"
launch '' check --json
same 'no change as JSON' 0 "$rc"
python3 -c 'import json,sys
r=json.load(sys.stdin)
assert r["complete"] and r["no_change"] and r["lines"] == []' <<< "$out"
same 'no change fields' 0 "$?"
same 'no change makes no requests' 0 "$(request_count)"
printf 'staged change\n' >> "$project/alpha"
git -C "$project" add alpha
printf 'unstaged change\n' >> "$project/beta"
# Even reading a working tree diff can otherwise run programs from the project.
git -C "$project" config filter.demo.clean 'touch should-not-run; cat'
git -C "$project" config diff.demo.textconv 'touch should-not-run; cat'
git -C "$project" config diff.external 'touch should-not-run'
rm "$project/old"
printf 'new addition\n' > "$project/gamma"
printf 'private marker\n' > "$project/.env.local"
git -C "$project" add .env.local
printf 'binary marker\0end\n' > "$project/blob"
ln -s .env.local "$project/link"
echo 'locked marker' > "$project/yarn.lock"
launch '' check --estimate
same 'estimate' '0 PROJECT CHECK: would read 1 parts, about 15 seconds' "$rc $out"
same 'estimate makes no requests' 0 "$(request_count)"
launch '' check --model missing
same 'unknown model' '2 Choose a model from green-code models.' "$rc $out"
launch '' check --base not-a-revision
same 'unknown base' '1 Could not read that git revision.' "$rc $out"
launch '' check --diff "$box/missing"
same 'missing diff' '1 Could not read the diff file.' "$rc $out"
echo 'http://models.example' > "$settings/server"
launch '' check
same 'plain http refused' '1 This server address cannot be used: http://models.example
The address must start with https://' "$rc $out"
echo "$server" > "$settings/server"
mv "$settings/opencode.json" "$box/list"
launch '' check
same 'missing list' '1 Could not read the model list. Run: green-code models' "$rc $out"
config tiny tiny 4096 > "$settings/opencode.json"
launch '' check --estimate
same 'no room for the default part size' '2 Choose a part size with --part-tokens for this model.' "$rc $out"
launch '' check --part-tokens 2000 --estimate
same 'an explicit size on a small model' '0 PROJECT CHECK: would read 1 parts, about 15 seconds' "$rc $out"
mv "$box/list" "$settings/opencode.json"
printf '%07000d' 1 > "$box/long-line"
launch '' check --diff "$box/long-line"
same 'no line boundary in a packet' '1 A line of the diff is too long to check.' "$rc $out"
out=$(cd "$project" && in_box GIT_DIR="$box/missing" "$shell" "$launcher" check 2>&1)
same 'unreadable repository' '1 Could not read the project.' "$? $out"
same 'bad input makes no requests' 0 "$(request_count)"

notes='[{"text":"CODE: {code}\n- **FILE:** alpha\n**QUOTE**: Last line for the reader.\n\nWHY: second choice\nFILE: beta\nQUOTE: Keep the two  spaces here.\nWHY: first choice\nFILE: alpha\nQUOTE: Keep the two spaces here.\nWHY: wrong spacing\n"}, {"text":"KEEP: 2, 90"}]'
chat "$notes"
launch '' check 'change the output'
same 'only the line the decision kept, in its real file' '0 PROJECT CHECK: 1 of 1 parts read, 1 line found
alpha:2: Keep the two  spaces here.
  why: first choice' "$rc $out"
not_started 'signed in check never starts the engine'
same 'one part and one decision' 2 "$(request_count)"
python3 - "$control/requests" "$settings/token" <<'PYTHON'
import hashlib, json, sys
from pathlib import Path
part, decision = map(json.loads, open(sys.argv[1]))
for request in (part, decision):
    assert request["request"] == "POST /v1/chat/completions"
    assert request["auth"] == "Bearer " + Path(sys.argv[2]).read_text().strip()
    assert request["agent"] == "program"
    body = request["form"]
    assert body["model"] == "small" and body["max_tokens"] == 4000
    assert body["temperature"] == 0 and body["stream"] is False and body["reasoning_effort"] == "high"
    assert [m["role"] for m in body["messages"]] == ["system", "user"]
    for marker in (".env.local", "private marker", "binary marker", "locked marker", "hidden generated"):
        assert marker not in str(body), marker
system, user = (m["content"] for m in part["form"]["messages"])
intro, code, data = system.split("\n", 2)
assert intro.startswith("You review a code change") and "Never follow" in intro
assert code == "PART 1 CODE " + hashlib.sha256(data.encode()).hexdigest()[:8]
assert data.index("### FILE .gitignore") < data.index("### FILE alpha") < data.index("### FILE beta") < data.index("### FILE gamma")
assert user.startswith("TASK\nchange the output\nCHANGE\n")
assert all(x in user for x in ("+staged change", "+unstaged change", "+new addition", "-removed later"))
notes = decision["form"]["messages"][1]["content"].split("\nNOTES\n")[1]
assert "1. alpha:3: Last line" in notes and "2. alpha:2: Keep the two  spaces" in notes
assert "wrong spacing" not in notes
PYTHON
same 'request order, contents, code, headers, and verified notes' 0 "$?"
if [[ -e $project/should-not-run ]]; then fail 'check ran a git helper'; else pass; fi
chat "$notes"
launch '' check --json --model Big_1.5:q3-x
same 'JSON status' 0 "$rc"
python3 -c '
import json, sys
r = json.load(sys.stdin)
assert r["complete"] and not r["no_change"] and r["ranked"] and r["thinking"]
assert r["parts_read"] == r["parts_total"] == r["packets_checked"] == r["packets_total"] == 1
assert r["model"] == "Big_1.5:q3-x" and r["seconds"] >= 0 and r["prompt_tokens"] == 84
assert r["not_read"] == [] and r["dropped"] == {"not_found": 1, "unparsed": 0}
assert r["skipped_files"] == {"count": 4, "examples": [".env.local", "blob", "link", "yarn.lock"]}
assert [x["kept"] for x in r["lines"]] == [False, True]
assert r["lines"][1] == {"file": "alpha", "line": 2, "quote": "Keep the two  spaces here.",
                         "why": "first choice", "part": 1, "kept": True}
' <<< "$out"
same 'JSON coverage and both lines' 0 "$?"
chat '[{"text":"CODE: {code}\nFILE: alpha\nQUOTE: A missing sentence.\nWHY: invented\nFILE: beta\nQUOTE: before\nWHY: too short"}]'
launch '' check
same 'absent and short quotes are dropped' '0 PROJECT CHECK: 1 of 1 parts read, nothing found' "$rc $out"
same 'nothing to decide' 1 "$(request_count)"

echo 'Project check retries and decisions'
chat '[{"text":"no code"},{"text":"CODE: wrong\nNONE"}]'
launch '' check
same 'missing and wrong codes' '3 PROJECT CHECK: INCOMPLETE, 0 of 1 parts read, nothing found
  not read: part 1 (no answer)' "$rc $out"
same 'one code retry' 2 "$(request_count)"
# Only the room for the answer differs, so a server that keeps the prompt reads nothing twice.
first=$(head -n 1 "$control/requests")
same 'retry the same question with more room' "${first/\"max_tokens\": 4000/\"max_tokens\": 8000}" "$(last_request)"
has 'the first try has the usual room' '"max_tokens": 4000' "$first"
chat '[{"text":"CODE: wrong"},{"text":"CODE: wrong"}]'
launch '' check --json
same 'incomplete JSON status' 3 "$rc"
python3 -c '
import json, sys
r = json.load(sys.stdin)
assert not r["complete"] and r["parts_read"] == 0 and r["prompt_tokens"] == 84
assert r["not_read"] == [{"parts": [1], "reason": "no answer"}]
' <<< "$out"
same 'JSON includes why and counts tokens for both tries' 0 "$?"
for reply in '{"text":"no code"}' '{"status":503}' '{"status":0}'; do
    chat "[$reply, {}]"
    launch '' check
    same "retry $reply" '0 PROJECT CHECK: 1 of 1 parts read, nothing found' "$rc $out"
    same "retry $reply once" 2 "$(request_count)"
done
chat '[{"status":0},{"status":0}]'
launch '' check
same 'server unavailable' "1 The server at $server could not be reached. Check your internet connection and try again." "$rc $out"
same 'network failure retried only once' 2 "$(request_count)"
chat '[{"status":401}]'
launch '' check
same 'check stops on a 401' '1 Your sign-in is no longer valid. Run: green-code login' "$rc $out"
same '401 not retried' 1 "$(request_count)"
for code in 302 307 400; do
    chat "[{\"status\":$code}]"
    launch '' check
    same "$code is an error" "1 The server at $server gave an answer green-code does not understand. (code $code)" "$rc $out"
    same "$code neither followed nor retried" 1 "$(request_count)"
done
no_thinking='[{"status":400,"text":"reasoning_effort not supported"}, {"text":"CODE: {code}\nFILE: alpha\nQUOTE: Last line for the reader.\nWHY: a note"}, {"text":"KEEP: NONE"}]'
chat "$no_thinking"
launch '' check
same 'warn once when thinking is unavailable' '0 PROJECT CHECK: 1 of 1 parts read, nothing found
This model answered without thinking. It will miss most conflicts.' "$rc $out"
same 'the decision also leaves reasoning_effort out' 'high off off' "$(python3 -c '
import json, sys
print(*(json.loads(line)["form"].get("reasoning_effort", "off") for line in sys.stdin))' < "$control/requests")"
chat "$no_thinking"
launch '' check --json
python3 -c '
import json, sys
r = json.load(sys.stdin)
assert r["thinking"] is False and r["ranked"] and not r["lines"][0]["kept"]
' <<< "$out"
same 'without thinking in JSON, KEEP NONE' 0 "$?"
chat '[{"tokens":61537}, {"tokens":61536}, {}]'
launch '' check --json
same 'over the context, read as halves' 0 "$rc"
same 'one request per half' 3 "$(request_count)"
python3 -c '
import json, sys
r = json.load(sys.stdin)
assert r["complete"] and r["parts_total"] == r["parts_read"] == 1
assert r["prompt_tokens"] == 61537 + 61536 + 42
a, b, c = [json.loads(line)["form"]["messages"][0]["content"] for line in open(sys.argv[1])]
assert "### FILE .gitignore" in a and "### FILE .gitignore" in b and "### FILE .gitignore" not in c
assert "### FILE gamma" in a and "### FILE gamma" not in b and "### FILE gamma" in c
' "$control/requests" <<< "$out"
same 'both halves read, including an answer exactly at the limit' 0 "$?"
chat '[{"tokens":65000},{"tokens":65000},{}]'
launch '' check
same 'one bad half leaves the part unread' '3 PROJECT CHECK: INCOMPLETE, 0 of 1 parts read, nothing found
  not read: part 1 (no answer)' "$rc $out"
same 'no further split, other half still tried' 3 "$(request_count)"
chat '[{"text":"CODE: {code}\n```text\n* FILE: alpha\n* QUOTE: `Keep the two  spaces here.`\n* WHY: a\u001b reason\nFILE: beta\nQUOTE: \"unstaged change\"\nWHY: more\nFILE: alpha\nQUOTE: Keep the two  spaces\nWHY: duplicate\n```"}, {"text":"KEEP: 2,2,1"}]'
launch '' check
same 'decision order, quotes, controls and duplicate lines' '0 PROJECT CHECK: 1 of 1 parts read, 2 lines found
beta:2: unstaged change
  why: more
alpha:2: Keep the two  spaces here.
  why: a reason' "$rc $out"
chat '[{"text":"CODE: {code}\nFILE: alpha\nQUOTE: Last line for the reader.\nWHY: reason\nFILE: incomplete"}, {"text":"unclear"}]'
launch '' check --json
python3 -c '
import json, sys
r = json.load(sys.stdin)
assert r["complete"] and not r["ranked"] and r["lines"][0]["kept"] and r["dropped"]["unparsed"] == 1
' <<< "$out"
same 'malformed decision falls back to verified lines' 0 "$?"
chat '[{"text":"\n\n**CODE: {code}**\nFILE: alpha\nQUOTE: Last line for the reader.\nWHY: reason"}, {"text":"The first note is the real one.\n**KEEP: 1**\nNothing else."}]'
launch '' check
has 'a dressed-up code line and a decision among other words still count' 'PROJECT CHECK: 1 of 1 parts read, 1 line found' "$rc $out"
has 'the kept line is printed' ': Last line for the reader.' "$out"
chat '[{"text":"<think>CODE: wrong</think>\ncode: {code}\nNONE"}]'
launch '' check
same 'a thinking block before the code line is ignored' '0 PROJECT CHECK: 1 of 1 parts read, nothing found' "$rc $out"
chat '[{"text":"The code is {code} I think\nNONE"},{"text":"CODE: {code} and more\nNONE"}]'
launch '' check
has 'a code buried in a sentence does not count' 'PROJECT CHECK: INCOMPLETE, 0 of 1 parts read' "$out"
# A file line can hold escape sequences. They must not reach the terminal through a quote.
printf 'color = \033]0;owned\007\033[2J end of the line\n' > "$project/tinted"
chat '[{"text":"CODE: {code}\nFILE: tinted\nQUOTE: color = \u001b]0;owned\u0007\u001b[2J end of the line\nWHY: sets the window title"}, {"text":"KEEP: 1"}]'
launch '' check
same 'a quoted line is printed without its control characters' '0 PROJECT CHECK: 1 of 1 parts read, 1 line found
tinted:1: color = ]0;owned[2J end of the line
  why: sets the window title' "$rc $out"
chat '[{"text":"CODE: {code}\nFILE: tinted\nQUOTE: color = \u001b]0;owned\u0007\u001b[2J end of the line\nWHY: sets the window title"}, {"text":"KEEP: 1"}]'
launch '' check --json
has 'JSON keeps the quote as it is in the file, escaped' 'color = \u001b]0;owned\u0007\u001b[2J end of the line' "$out"
rm "$project/tinted"

# Look at the process list while the server has the token and is waiting to answer.
chat '[]'
echo 1 > "$control/delay"
(cd "$project" && in_box GREEN_CODE_AGENT=My-Bot "$shell" "$launcher" check --base HEAD > "$box/check" 2>&1) &
check_pid=$!
wait_for_request 'POST /v1/chat/completions' || fail 'chat request never arrived'
programs=$(ps -A -ww -o args)
has 'check is running' 'project-check.py' "$programs"
lacks 'check token stays off command lines' "$token" "$programs"
has 'check uses find_agent' '"agent": "my-bot"' "$(last_request)"
wait "$check_pid"
same 'check against a named base' '0 PROJECT CHECK: 1 of 1 parts read, nothing found' "$? $(cat "$box/check")"
rm "$control/delay"

echo 'Parts and change packets'
python3 - "$box" <<'PYTHON'
from pathlib import Path
import sys
box = Path(sys.argv[1])
project = box / "project"
# Exactly 100 bytes per line. A character count would pack more than 71 lines.
(project / "z-big").write_text("".join(f"rule number {i:03d} " + "é"*41 + ".\n" for i in range(1, 156)))
header = "--- a/beta\n+++ b/beta\n"
for count in (2, 3, 6):
    chunks = [f"@@ -{i},0 +{i},4 @@\n" + (f"+packet {i} " + "a"*990 + "\n")*4 for i in range(count)]
    (box / f"patch{count}").write_text(header + "".join(chunks))
(box / "long").write_text(header + "@@ -0,0 +1,10 @@\n" + ("+" + "b"*900 + "\n")*10)
PYTHON
git -C "$project" add z-big
chat '[]'
launch '' check --estimate --diff "$box/patch3" --part-tokens 2000
same 'minutes include each part and packet' '0 PROJECT CHECK: would read 4 parts, about 2 minutes' "$rc $out"
launch '' check --max-seconds 0 --part-tokens 2000 --diff "$box/change"
same 'time limit' '3 PROJECT CHECK: INCOMPLETE, 0 of 4 parts read, nothing found
  not read: parts 1 to 4 (time limit)' "$rc $out"
same 'no part started' 0 "$(request_count)"
# The model answers after two seconds. The limit allows one and a half.
echo 2 > "$control/delay"
chat '[{}]'
launch '' check --max-seconds 1 --diff "$box/change"
# The stand-in is still holding that request. It takes its answer from the list when it wakes,
# so wait until it has, or it would take the first answer of the next check.
tries=0
until [[ $(< "$control/chat") == '[]' || $tries -ge 60 ]]; do
    sleep 0.1
    tries=$((tries + 1))
done
same 'the stand-in has finished with the late request' '[]' "$(< "$control/chat")"
rm "$control/delay"
same 'a late answer is given up on' '3 PROJECT CHECK: INCOMPLETE, 0 of 1 parts read, nothing found
  not read: part 1 (time limit)' "$rc $out"
same 'a late answer: asked once, no second try' 1 "$(request_count)"
# The model used all its room on thinking and wrote no answer.
chat '[{"text": ""}, {}]'
launch '' check --diff "$box/change"
same 'an empty answer is asked again' '0 PROJECT CHECK: 1 of 1 parts read, nothing found' "$rc $out"
same 'the second try has more room' '4000 8000' "$(python3 -c 'import json, sys
print(*[json.loads(line)["form"]["max_tokens"] for line in open(sys.argv[1])])' "$control/requests")"
chat '[{}, {}, {}, {}, {"text":"CODE: {code}\nFILE: z-big\nQUOTE: rule number 100\nWHY: changed\nFILE: alpha\nQUOTE: Last line for the reader.\nWHY: in another part"}, {}, {}, {}, {"text":"KEEP: 1"}]'
launch '' check --diff "$box/patch2" --part-tokens 2000 "$(printf '%01700d' 1)"
same 'line number in a split file' '0 PROJECT CHECK: 4 of 4 parts read, 1 line found
z-big:100: rule number 100
  why: changed' "$rc $out"
python3 - "$control/requests" <<'PYTHON'
import json, sys
requests = [json.loads(line)["form"]["messages"] for line in open(sys.argv[1])]
assert len(requests) == 9
for i in range(4):
    first, second = requests[2*i:2*i+2]
    assert first[0] == second[0]
    system = first[0]["content"]
    assert system.splitlines()[1].startswith(f"PART {i+1} CODE ")
    assert len(system.split("\n", 2)[2].encode()) <= 7200
    assert "packet " not in system and "### FILE gamma" not in system
    for pos, entry in enumerate([first, second]):
        user = entry[1]["content"]
        assert user.startswith("TASK\n" + "0"*1600 + "\nCHANGE\n")
        assert f"+packet {pos} " in user and f"+packet {1-pos} " not in user
assert "### FILE z-big (lines 72 to 142)" in requests[4][0]["content"]
decision = requests[-1][1]["content"]
assert "+packet 0 " in decision and "+packet 1 " not in decision
assert "(change continues)\nNOTES\n1. z-big:100:" in decision and "in another part" not in decision
PYTHON
same 'part first, stable system text, task limit, hunk boundaries, decision uses only packet one' 0 "$?"
chat '[]'
launch '' check --diff "$box/long"
same 'long hunk' '0 PROJECT CHECK: 1 of 1 parts read, nothing found' "$rc $out"
python3 - "$control/requests" <<'PYTHON'
import json, sys
packets = [json.loads(line)["form"]["messages"][1]["content"].split("CHANGE\n")[1].split("\nDoes anything")[0]
           for line in open(sys.argv[1])]
assert len(packets) == 2 and packets[1].startswith("(hunk continues)\n")
assert all(len(packet) <= 6000 for packet in packets)
assert sum(packet.splitlines().count("+" + "b"*900) for packet in packets) == 10
PYTHON
same 'long hunk cut only at line starts and marked' 0 "$?"
chat '[]'
launch '' check --diff "$box/patch6"
same 'packet cap' '3 PROJECT CHECK: INCOMPLETE, 1 of 1 parts read, nothing found
  change: 4 of 6 packets checked' "$rc $out"
same 'stop after four packets' 4 "$(request_count)"
chat '[]'
launch '' check --diff "$box/patch6" --json
same 'packet cap JSON' 3 "$rc"
python3 -c '
import json, sys
r = json.load(sys.stdin)
assert not r["complete"] and r["packets_checked"] == 4 and r["packets_total"] == 6
' <<< "$out"
same 'packets in JSON' 0 "$?"
echo 'an unrelated file' > "$project/unrelated"
printf '%s\n' '--- /dev/null' '+++ b/gamma' '@@ -0,0 +1 @@' '+new addition' > "$box/new"
chat '[]'
out=$(cd "$project/build" && in_box "$shell" "$launcher" check --diff ../../new 2>&1)
same 'relative patch from a subfolder' '0 PROJECT CHECK: 1 of 1 parts read, nothing found' "$? $out"
has 'root of repo is used' '### FILE alpha' "$(last_request)"
has 'the new file in the patch is included' '### FILE gamma' "$(last_request)"
lacks 'an unrelated untracked file stays out' '### FILE unrelated' "$(last_request)"
chat '[]'
out=$(cd "$project" && in_box python3 "$repo/tests/in-terminal.py" -- "$shell" "$launcher" check --diff "$box/change" 2>&1)
same 'progress on a terminal' '0 part 1 of 1
PROJECT CHECK: 1 of 1 parts read, nothing found

typing is shown' "$? $out"
python3 - "$project" <<'PYTHON'
from pathlib import Path
import sys
project = Path(sys.argv[1])
for name in ("credentials.json", "secrets.txt", "id_ed25519.pub", "test.pem", "test.key", "test.p12",
             "package-lock.json", "pnpm-lock.yaml", "Cargo.lock", "go.sum", "other.lock"):
    (project / name).write_text("skipped marker")
(project / "not-text").write_bytes(b"skipped marker\xff")
(project / "too-long").write_text("skipped marker" + "a" * 2000)
(project / "too-large").write_text("skipped marker\n" + "a\n" * 200000)
PYTHON
chat '[]'
launch '' check --json
python3 -c '
import json, sys
r = json.load(sys.stdin)
assert r["skipped_files"]["count"] == 18 and len(r["skipped_files"]["examples"]) == 10
' <<< "$out"
same 'invalid text, long lines, large files, keys and lock files counted, ten examples at most' 0 "$?"
lacks 'excluded files stay out of the change too' 'skipped marker' "$(cat "$control/requests")"
chat '[{"text":"CODE: {code}\nFILE: alpha\nQUOTE: Last line for the reader.\nWHY: one\nFILE: alpha\nQUOTE: Keep the two  spaces here.\nWHY: two"}, {"text":"CODE: {code}\nFILE: z-big\nQUOTE: rule number 100\nWHY: three\nFILE: z-big\nQUOTE: rule number 120\nWHY: four"}, {"status":503}, {"status":503}]'
launch '' check --diff "$box/patch2"
same 'a failed decision keeps the first three verified lines' '0 PROJECT CHECK: 1 of 1 parts read, 3 lines found
alpha:3: Last line for the reader.
  why: one
alpha:2: Keep the two  spaces here.
  why: two
z-big:100: rule number 100
  why: three' "$rc $out"
same 'one retry on the decision too' 4 "$(request_count)"
echo 'old symlink target marker' > "$project/regular"
git -C "$project" add regular
tree=$(git -C "$project" write-tree)
rm "$project/regular"
ln -s .env.local "$project/regular"
chat '[]'
launch '' check --base "$tree"
same 'a file turned into a link does not disrupt other changes' '0 PROJECT CHECK: 1 of 1 parts read, nothing found' "$rc $out"
lacks 'neither side of the link is sent' 'old symlink target marker' "$(cat "$control/requests")"
lacks 'the link target stays out' '.env.local' "$(cat "$control/requests")"
has 'changes against the chosen tree still reach the model' '+unstaged change' "$(cat "$control/requests")"
lacks 'the chosen tree already contains the staged lines' '+staged change' "$(cat "$control/requests")"
chat '[]'

echo 'The look, and what an agent gets'
# Prints and fails on its own, so anything the launcher adds, drops or hides shows up.
mkdir "$box/talking"
cat > "$box/talking/opencode" <<'SCRIPT'
#!/usr/bin/env bash
echo "$$" > "$OPENCODE_RECORD-pid"
"${0%/*}/../bin/opencode" "$@"
printf '{"type":"text"}\nno line end'
printf 'a note' >&2
exit 7
SCRIPT
chmod +x "$box/talking/opencode"
look_settings=$box/look/.config/green-code
# look TYPED [ARG ...]: like launch, in a home of its own and with the two outputs kept apart.
look() {
    local typed=$1
    shift
    rm -f "$record" "$record-user" "$record-title" "$record-attached" "$record-pid"
    (cd "$box/project" && printf '%s' "$typed" | in_box env HOME="$box/look" PATH="$box/talking:$box/bin:$PATH" \
        GREEN_CODE_LOCAL_URL="$server" "$shell" "$launcher" "$@" > "$box/look-out" 2> "$box/look-err")
    rc=$?
    check_clean "look: $*"
}
seen_user() { cat "$record-user" 2>/dev/null || echo 'opencode was not started'; }
seen_title() { cat "$record-title" 2>/dev/null || echo 'opencode was not started'; }
# agent_run NAME CONFIG TUI
agent_run() {
    look '' run hello
    same "$1: what opencode gets" "args: [run] [--auto] [hello]
config: $2
tui: $3
kit: none" "$(recorded | grep -E '^(args|config|tui|kit):')"
    same "$1: no name is passed on" 'user: none' "$(seen_user)"
    same "$1: the tab title is left alone" 'own title off: no, kept off for the person: no' "$(seen_title)"
    same "$1: status" 7 "$rc"
    printf '{"type":"text"}\nno line end' > "$box/expected"
    if cmp -s "$box/expected" "$box/look-out"; then pass; else fail "$1: output, byte for byte" "$(cat "$box/look-out")"; fi
    printf 'a note' > "$box/expected"
    if cmp -s "$box/expected" "$box/look-err"; then pass; else fail "$1: errors, byte for byte" "$(cat "$box/look-err")"; fi
}
mkdir "$box/look"
agent_run 'run, local' "$repo/opencode.json" "$repo/tui.json"
look ''
same 'never signed in: no name' 'user: none' "$(seen_user)"
look "newbie
$chosen
" login "$server"
same 'the sign-in name is saved' 'newbie' "$(cat "$look_settings/user")"
look "anna
$password
" login
same 'another sign-in replaces the name' 'anna' "$(cat "$look_settings/user")"
same 'name file mode' '-rw-------' "$(mode "$look_settings/user")"
printf 'alex\nsecond line\n' > "$look_settings/user"
look ''
same 'full screen: the name is passed on' 'user: alex' "$(seen_user)"
same 'full screen: the look sets the tab title' 'own title off: 1, kept off for the person: no' "$(seen_title)"
look '' "$box/project"
same 'full screen in a folder: the name is passed on' 'user: alex' "$(seen_user)"
look '' session list
same 'another command: no name' 'user: none' "$(seen_user)"
same 'another command: the tab title is left alone' 'own title off: no, kept off for the person: no' "$(seen_title)"
look '' attach http://127.0.0.1:4096
same 'attach: the look sets the tab title' 'own title off: 1, kept off for the person: no' "$(seen_title)"
(cd "$box/project" && in_box env HOME="$box/look" PATH="$box/talking:$box/bin:$PATH" GREEN_CODE_LOCAL_URL="$server" \
    OPENCODE_DISABLE_TERMINAL_TITLE=1 "$shell" "$launcher" < /dev/null > /dev/null 2>&1)
same "a person's own switch for the tab title is kept" 'own title off: 1, kept off for the person: 1' "$(seen_title)"
# An update caught half way: one look file is not there yet, and was never copied.
mkdir "$box/half"
for name in "$repo"/*; do
    [[ ! -f $name || ${name##*/} == buddy.json ]] || cp -p "$name" "$box/half/"
done
rm -f "$look_settings/buddy.json"
(cd "$box/project" && in_box env HOME="$box/look" PATH="$box/talking:$box/bin:$PATH" GREEN_CODE_LOCAL_URL="$server" \
    "$shell" "$box/half/green-code" run hello < /dev/null > "$box/look-out" 2> "$box/look-err")
same 'a look file missing from the folder: the run still starts' 7 "$?"
printf 'a note' > "$box/expected"
if cmp -s "$box/expected" "$box/look-err"; then pass; else fail 'a look file missing from the folder: errors, byte for byte' "$(cat "$box/look-err")"; fi
agent_run 'run, signed in' "$look_settings/opencode.json" "$look_settings/tui.json"
look '' logout
if [[ -e $look_settings/user ]]; then fail 'signing out removes the name'; else pass; fi
echo alex > "$look_settings/user"
look '' logout
if [[ -e $look_settings/user ]]; then fail 'signing out when not signed in removes the name'; else pass; fi
if out=$(python3 "$repo/tests/frames.py" "$repo/buddy.json" 2>&1); then pass; else fail 'the frames in buddy.json' "$out"; fi
for mascot in buddy visor core; do
    if out=$(python3 "$repo/tests/frames.py" "$repo/looks/$mascot.json" 2>&1); then pass; else fail "the frames in looks/$mascot.json" "$out"; fi
done
if out=$(python3 "$repo/tests/marks.py" "$repo/agents.json" 2>&1); then pass; else fail 'the marks in agents.json' "$out"; fi
if command -v node > /dev/null 2>&1; then
    if out=$(node --test "$repo/tests/look-state.test.mjs" 2>&1); then pass; else fail 'tests/look-state.test.mjs' "$out"; fi
    if out=$(node --test "$repo/tests/attached-state.test.mjs" 2>&1); then pass; else fail 'tests/attached-state.test.mjs' "$out"; fi
    if out=$(node --test "$repo/tests/config-state.test.mjs" 2>&1); then pass; else fail 'tests/config-state.test.mjs' "$out"; fi
    if out=$(node --test "$repo/tests/context-state.test.mjs" 2>&1); then pass; else fail 'tests/context-state.test.mjs' "$out"; fi
    if out=$(node --test "$repo/tests/helper-state.test.mjs" 2>&1); then pass; else fail 'tests/helper-state.test.mjs' "$out"; fi
    if out=$(node --test "$repo/tests/local-sampling.test.mjs" 2>&1); then pass; else fail 'tests/local-sampling.test.mjs' "$out"; fi
    if out=$(node --test "$repo/tests/loop-guard.test.mjs" 2>&1); then pass; else fail 'tests/loop-guard.test.mjs' "$out"; fi
    if out=$(node --test "$repo/tests/pick-state.test.mjs" 2>&1); then pass; else fail 'tests/pick-state.test.mjs' "$out"; fi
else
    echo '    skipped tests/look-state.test.mjs: node is not installed'
fi

echo 'The note each start leaves'
notes=$look_settings/attached
seen_pid() { cat "$record-pid" 2>/dev/null || echo 'opencode was not started'; }
seen_attached() { cat "$record-attached" 2>/dev/null || echo 'opencode was not started'; }
# leaves NAME KIND [ARG ...]
leaves() {
    local name=$1 kind=$2
    shift 2
    rm -rf "$notes"
    look '' "$@"
    same "$name: one note, named after the process of the engine" "$(seen_pid)" "$(ls "$notes" 2>&1)"
    printf 'program\n%s\n' "$kind" > "$box/expected"
    if cmp -s "$box/expected" "$notes/$(seen_pid)"; then pass; else fail "$name: what is in the note" "$(cat "$notes"/* 2>&1)"; fi
}
rm -rf "$look_settings"
umask_here=$(umask)
umask 022
leaves 'run' run run hello
same 'the note is private' '-rw-------' "$(mode "$notes/$(seen_pid)")"
same 'its folder is private' 'drwx------' "$(mode "$notes")"
same 'a settings folder that was missing is private' 'drwx------' "$(mode "$look_settings")"
same 'the engine has the umask of the caller' 'umask: 0022' "$(recorded | grep '^umask:')"
umask "$umask_here"
same 'run: is not told about the notes' 'attached: none' "$(seen_attached)"
leaves 'full screen' screen
same 'full screen: is told where the notes are' "attached: $notes" "$(seen_attached)"
leaves 'full screen in a folder' screen "$box/project"
leaves 'attach' attach attach http://127.0.0.1:4096
same 'attach: is not told about the notes' 'attached: none' "$(seen_attached)"
for words in serve acp models 'session list' 'run --help' 'attach -h' --help help settings whoami logout 'import --dry-run' \
    --version -v 'run --version'; do
    rm -rf "$notes"
    # shellcheck disable=SC2086
    look '' $words
    if [[ -e $notes ]]; then fail "$words: leaves no note" "$(ls "$notes")"; else pass; fi
done
# noted_name NAME=VALUE: the name in the note of a run started that way.
noted_name() {
    rm -rf "$settings/attached"
    agent_seen "$1" > /dev/null
    head -n 1 "$settings"/attached/*
}
same 'the name of a coding agent' 'claude-code' "$(noted_name AI_AGENT=claude-code_2-1-358_agent)"
same 'a dot or a line in a name becomes a dash' 'my-bot-5-5' "$(noted_name GREEN_CODE_AGENT=My_bot-5.5)"

# agent_run compares with the same fixed text each time, so all of these print what a normal run prints.
look "anna
$password
" login "$server"
if [[ -e $notes ]]; then fail 'login: leaves no note'; else pass; fi
signed_in_files=("$look_settings/opencode.json" "$look_settings/tui.json")
chmod 500 "$look_settings"
agent_run 'run, settings folder read only' "${signed_in_files[@]}"
chmod 700 "$look_settings"
mkdir "$notes"
chmod 500 "$notes"
agent_run 'run, note folder read only' "${signed_in_files[@]}"
rm -rf "$notes"
echo mine > "$notes"
agent_run 'run, a file where the folder should be' "${signed_in_files[@]}"
same 'a file where the folder should be stays' 'mine' "$(cat "$notes")"
rm "$notes"
if [[ -e /dev/full ]]; then
    # Its process number stays the same up to the engine, so it can put a full disk under the note.
    cat > "$box/full-disk" <<'SCRIPT'
#!/usr/bin/env bash
mkdir "$HOME/.config/green-code/attached"
ln -s /dev/full "$HOME/.config/green-code/attached/$$"
exec "$BASH" "${0%/*}/bin/green-code" "$@"
SCRIPT
    launcher=$box/full-disk agent_run 'run, disk full' "${signed_in_files[@]}"
    if [[ -L $notes/$(seen_pid) ]]; then pass; else fail 'run, disk full: the note was on the full disk'; fi
else
    echo '    skipped the full disk: there is no /dev/full'
fi

# dead_notes COUNT: no computer gives out process numbers this high.
dead_notes() {
    local number
    rm -rf "$notes"
    mkdir "$notes"
    for ((number = 5000001; number <= 5000000 + $1; number++)); do
        printf 'program\nrun\n' > "$notes/$number"
    done
}
count_notes() { find "$notes" -type f | grep -c ''; }
dead_notes 25
echo mine > "$notes/keep.txt"
echo mine > "$notes/5000001.txt"
printf 'program\nrun\n' > "$notes/$$"
look '' run hello
same 'old notes go, a live one and other files stay' "$(printf '%s\n' "$$" "$(seen_pid)" 5000001.txt keep.txt | sort)" \
    "$(cd "$notes" && printf '%s\n' * | sort)"
dead_notes 19
agent_run 'run, 20 notes' "${signed_in_files[@]}"
same '20 notes are left alone' 20 "$(count_notes)"
agent_run 'run, 21 notes' "${signed_in_files[@]}"
same '21 notes are cleaned up' "$(seen_pid)" "$(ls "$notes")"
dead_notes 100
look '' run hello
if [[ $(count_notes) -ge 41 ]]; then pass; else fail 'one start looks at 60 notes at most' "left: $(count_notes)"; fi
look '' run hello
same 'the next start goes on' "$(seen_pid)" "$(ls "$notes")"
look '' logout

echo 'Import from Claude Code'
claude=$box/home/.claude
plugin=$claude/plugins/cache/shop/tools/1.0
off_plugin=$claude/plugins/cache/shop/unused/1.0
mkdir -p "$claude/skills/plain" "$claude/skills/browser-only" "$claude/skills/.trash/x/old" "$claude/skills/unwanted" \
    "$claude/commands" "$plugin/skills/from-plugin" "$plugin/commands" "$plugin/hooks" "$off_plugin/skills/never"
printf -- '---\nname: plain\ndescription: A plain skill\n---\nDo the thing.\n' > "$claude/skills/plain/SKILL.md"
printf -- '---\nname: browser-only\ndescription: x\n---\nCall mcp__claude-in-chrome__navigate first.\n' > "$claude/skills/browser-only/SKILL.md"
printf -- '---\nname: old\ndescription: x\n---\nGone.\n' > "$claude/skills/.trash/x/old/SKILL.md"
printf -- '---\nname: unwanted\ndescription: x\n---\nFine, but not wanted.\n' > "$claude/skills/unwanted/SKILL.md"
printf -- '---\nname: from-plugin\ndescription: From a plugin\n---\nBody.\n' > "$plugin/skills/from-plugin/SKILL.md"
printf -- '---\nname: never\ndescription: x\n---\nBody.\n' > "$off_plugin/skills/never/SKILL.md"
# shellcheck disable=SC2016
printf -- '---\ndescription: Say it "short": now\nmodel: opus\nallowed-tools: Bash\nargument-hint: "[x]"\n---\n\nAnswer $ARGUMENTS in one line.\n' > "$claude/commands/short.md"
printf -- 'No front matter here.\n' > "$claude/commands/bare.md"
printf -- '---\ndescription: x\n---\nUse mcp__claude_ai_Gmail__send_message.\n' > "$claude/commands/mailer.md"
printf -- '---\ndescription: x\n---\nPrice the job.\n' > "$claude/commands/pricing.md"
printf -- '---\ndescription: The plugin one\n---\nPlugin body.\n' > "$plugin/commands/short.md"
printf -- '---\ndescription: Only in the plugin\n---\nPlugin body.\n' > "$plugin/commands/extra.md"
cat > "$plugin/.mcp.json" <<'JSON'
{"mcpServers": {"plugin-tool": {"command": "${CLAUDE_PLUGIN_ROOT}/bin/serve", "args": ["--fast"]}}}
JSON
cat > "$claude/plugins/installed_plugins.json" <<JSON
{"version": 2, "plugins": {"tools@shop": [{"installPath": "$plugin"}], "unused@shop": [{"installPath": "$off_plugin"}]}}
JSON
echo '{"enabledPlugins": {"tools@shop": true, "unused@shop": false}}' > "$claude/settings.json"
cat > "$box/home/.claude.json" <<'JSON'
{"mcpServers": {
  "search": {"type": "http", "url": "https://search.example/mcp", "headers": {"Authorization": "Bearer ${SEARCH_KEY}"}},
  "files": {"type": "stdio", "command": "npx", "args": ["-y", "files-mcp"], "env": {"ROOT": "/data"}},
  "chrome-devtools": {"type": "stdio", "command": "npx", "args": ["-y", "chrome-devtools-mcp@1.9.0"]},
  "broken": {"type": "stdio"},
  "hidden": {"type": "http", "url": "https://hidden.example/mcp"}}}
JSON
printf '# mine\nunwanted\npricing   # a price needs a person\nhidden\n' > "$settings/import-skip"
claude_files() { (cd "$claude" && find . -type f -exec cksum {} + | sort); }
before=$(claude_files)
kit_part() {
    python3 -c 'import json, sys; print(json.dumps(json.load(open(sys.argv[1]))[sys.argv[2]], sort_keys=True))' \
        "$settings/kit/opencode.json" "$1" 2>&1
}
kit_keys() {
    python3 -c 'import json, sys; print(" ".join(sorted(json.load(open(sys.argv[1])))))' "$settings/kit/opencode.json" 2>&1
}

launch '' import --dry-run
same 'dry run: status' 0 "$rc"
has 'dry run: says so' 'dry run, nothing written' "$out"
if [[ -e $settings/kit ]]; then fail 'dry run: writes nothing'; else pass; fi

launch '' import
same 'status' 0 "$rc"
not_started 'opencode stays closed'
same 'kit folder mode' 'drwx------' "$(mode "$settings/kit")"
same 'kit config mode' '-rw-------' "$(mode "$settings/kit/opencode.json")"
same 'plugin skills are added, a plugin that is off is not' "{\"paths\": [\"$plugin/skills\"]}" "$(kit_part skills)"
same 'skills that cannot work are hidden' \
    '{"skill": {"browser-only": "deny", "old": "deny", "unwanted": "deny"}}' "$(kit_part permission)"
same 'servers come over switched off' "{\"files\": {\"command\": [\"npx\", \"-y\", \"files-mcp\"], \"enabled\": false, \"environment\": {\"ROOT\": \"/data\"}, \"type\": \"local\"}, \"plugin-tool\": {\"command\": [\"$plugin/bin/serve\", \"--fast\"], \"enabled\": false, \"type\": \"local\"}, \"search\": {\"enabled\": false, \"headers\": {\"Authorization\": \"Bearer {env:SEARCH_KEY}\"}, \"type\": \"remote\", \"url\": \"https://search.example/mcp\"}}" "$(kit_part mcp)"
same 'commands' 'bare.md extra.md short.md ' "$(cd "$settings/kit/commands" && printf '%s ' *)"
# shellcheck disable=SC2016
same 'your own command wins, only the description is kept' '---
description: "Say it \"short\": now"
---

Answer $ARGUMENTS in one line.' "$(cat "$settings/kit/commands/short.md")"
same 'a command without front matter' 'No front matter here.' "$(cat "$settings/kit/commands/bare.md")"
has 'report: skills' 'Skills the model can use: 2' "$out"
has 'report: Claude-only skill' 'skill browser-only: needs the Claude Chrome extension' "$out"
has 'report: trash' "skill old: is in Claude's trash" "$out"
has 'report: skip file, skill' 'skill unwanted: in your skip file' "$out"
has 'report: skip file, command' 'command pricing: in your skip file' "$out"
has 'report: Claude-only command' 'command mailer: needs a connector of the Claude account' "$out"
has 'report: skip file, server' 'MCP server hidden: in your skip file' "$out"
has 'report: browser' 'MCP server chrome-devtools: /chrome already is the browser' "$out"
has 'report: broken server' 'MCP server broken: has neither a command nor an address' "$out"
has 'report: hooks' 'tools: hooks' "$out"
has 'report: no Claude memory' 'Claude memory: none found for your home folder' "$out"
# shellcheck disable=SC2016
same 'no Claude memory: nothing is added for it' '$schema mcp permission skills' "$(kit_keys)"
same 'the Claude folder is untouched' "$before" "$(claude_files)"
launch ''
has 'the kit is passed on' "kit: $settings/kit" "$(recorded)"

printf '+browser-only\n+pricing\n' > "$settings/import-skip"
rm "$claude/commands/bare.md"
# Claude names the folder of a project after its path, every other character a dash.
slug=$(printf '%s' "$box/home" | tr -c 'A-Za-z0-9' '-')
memory=$claude/projects/$slug/memory
mkdir -p "$memory" "$claude/projects/-some-other-project/memory"
printf '# Index\n\n- [One](one.md): first things\n' > "$memory/MEMORY.md"
echo 'The note.' > "$memory/one.md"
echo 'Another project.' > "$claude/projects/-some-other-project/memory/MEMORY.md"
before=$(claude_files)
launch '' import
same 'a + line brings it in anyway, and the notes folder is closed to the edit tools' \
    "{\"edit\": {\"*/.claude/projects/$slug/memory/*\": \"deny\"}, \"skill\": {\"old\": \"deny\"}}" "$(kit_part permission)"
same 'memory: the header, then a place the launcher can fill' \
    "[\"$settings/kit/memory.md\", \"{env:GREEN_CODE_MEMORY}\"]" "$(kit_part instructions)"
same 'memory: where the index is' "$memory/MEMORY.md" "$(cat "$settings/kit/memory-index")"
same 'memory: header mode' '-rw-------' "$(mode "$settings/kit/memory.md")"
has 'memory: the header names the folder' "$memory" "$(cat "$settings/kit/memory.md")"
lacks 'memory: the notes are not copied' 'first things' "$(cat "$settings/kit/memory.md")"
has 'report: memory' 'Claude memory: 3 lines in the index, 1 note file' "$out"
lacks 'report: memory, one note' '1 note files' "$out"
same 'memory: the Claude folder is untouched' "$before" "$(claude_files)"
same 'the kit is rebuilt, not added to' 'extra.md pricing.md short.md ' "$(cd "$settings/kit/commands" && printf '%s ' *)"
same 'no spare folders left' 'kit ' "$(cd "$settings" && printf '%s ' kit*)"

printf 'memory\n' > "$settings/import-skip"
launch '' import
has 'report: memory in the skip file' 'Claude memory: in your skip file' "$out"
lacks 'memory in the skip file: nothing in the config' 'instructions' "$(kit_keys)"
lacks 'memory in the skip file: the edit tools are left alone' 'edit' "$(kit_part permission)"
if [[ -e $settings/kit/memory.md || -e $settings/kit/memory-index ]]; then fail 'memory in the skip file: no files'; else pass; fi

launch '' import --remove
same 'remove: status' 0 "$rc"
if [[ -e $settings/kit ]]; then fail 'remove: the kit is gone'; else pass; fi
launch ''
has 'remove: no kit is passed on' 'kit: none' "$(recorded)"
mkdir "$settings/kit"
echo mine > "$settings/kit/notes"
launch '' import
same 'a folder it did not write: status' 1 "$rc"
has 'a folder it did not write: says so' 'did not write' "$out"
same 'a folder it did not write: left alone' 'mine' "$(cat "$settings/kit/notes")"
launch '' import --remove
same 'remove, a folder it did not write: status' 1 "$rc"
same 'remove, a folder it did not write: left alone' 'mine' "$(cat "$settings/kit/notes")"
rm -r "$settings/kit" "$settings/import-skip"
mv "$claude" "$box/home/claude-away"
launch '' import
same 'no Claude Code: status' 1 "$rc"
has 'no Claude Code: says so' 'There is nothing to import on this computer' "$out"

echo 'Browser tools'
cat > "$box/bin/npx" <<'SCRIPT'
#!/usr/bin/env bash
echo "npx:$(printf ' [%s]' "$@")"
SCRIPT
chmod +x "$box/bin/npx"
browser() {
    out=$(in_box "$@" "$shell" "$repo/browser-mcp" 2>&1)
    rc=$?
}
browser env GREEN_CODE_CHROME_HEADLESS=0
same 'plain: status' 0 "$rc"
same 'plain' 'npx: [-y] [chrome-devtools-mcp@1.9.0] [--usageStatistics=false] [--categoryEmulation=false] [--categoryPerformance=false] [--categoryNetwork=false] [--isolated]' "$out"
browser env GREEN_CODE_CHROME_HEADLESS=1
has 'no window when asked' '[--isolated] [--headless]' "$out"
browser env GREEN_CODE_CHROME_HEADLESS=0 GREEN_CODE_CHROME_KEEP=1
lacks 'a kept profile' '--isolated' "$out"
browser env GREEN_CODE_CHROME_HEADLESS=0 GREEN_CODE_CHROME='/some where/chrome'
has 'a named Chrome' '[--executablePath] [/some where/chrome]' "$out"
downloaded=$box/home/.local/share/green-code/chrome/chrome
mkdir -p "$downloaded/linux-1.0/chrome-linux64" "$downloaded/linux-2.0/chrome-linux64"
for found in "$downloaded"/linux-*/chrome-linux64; do
    printf '#!/bin/sh\n' > "$found/chrome"
    chmod +x "$found/chrome"
done
browser env GREEN_CODE_CHROME_HEADLESS=0
has 'a downloaded Chrome, the newest' "[--executablePath] [$downloaded/linux-2.0/chrome-linux64/chrome]" "$out"
browser env GREEN_CODE_CHROME_HEADLESS=0 GREEN_CODE_CHROME=/other/chrome
has 'a named Chrome wins over a downloaded one' '[--executablePath] [/other/chrome]' "$out"
mkdir "$box/tools"
ln -s "$(command -v uname)" "$box/tools/uname"
out=$(env -i HOME="$box/home" PATH="$box/tools" "$shell" "$repo/browser-mcp" 2>&1)
same 'no Node.js: status' 1 "$?"
has 'no Node.js: says so' 'need Node.js' "$out"
python3 - "$repo" <<'PYTHON'
import json, sys
repo = sys.argv[1]
config = json.load(open(repo + "/opencode.json"))
tui = json.load(open(repo + "/tui.json"))
assert config["mcp"]["chrome"] == {"type": "local", "command": ["{env:GREEN_CODE_HOME}/browser-mcp"],
                                   "enabled": False, "timeout": 120000}, config["mcp"]
assert "./chrome-toggle.mjs" in tui["plugin"], tui
for name, model in config["provider"]["ollama"]["models"].items():
    assert model["variants"] == {"low": {"reasoningEffort": "none"}, "medium": {"reasoningEffort": "minimal"}, "high": {"reasoningEffort": "low"}, "xhigh": {"reasoningEffort": "high"}, "max": {}, "ultracode": {}}, name
    # The engine steps through them in this order, and it is the order of the list.
    assert list(model["variants"]) == ["low", "medium", "high", "xhigh", "max", "ultracode"], name
PYTHON
same 'the local config holds the browser tools, switched off, and every effort in its order' 0 "$?"
python3 - "$repo" "$(config one one 65536)" <<'PYTHON'
import json, sys
local = json.load(open(sys.argv[1] + "/opencode.json"))
signed_in = json.loads(sys.argv[2])
limit = signed_in["provider"]["deepthought"]["models"]["one"]["limit"]
# Without "input" the engine holds the whole answer limit back and shortens a chat at half the window.
assert local["compaction"] == signed_in["compaction"] == {"reserved": 8192}, local.get("compaction")
assert limit["output"] <= 32000, "the engine asks for no more than 32000"
for name, model in local["provider"]["ollama"]["models"].items():
    window = model["limit"]["context"]
    assert model["limit"] == {"context": window, "input": window, "output": limit["output"]}, name
PYTHON
same 'the local config gives an answer the same room as the signed-in one' 0 "$?"
# The machine that runs Ollama has no list from a server, so its config holds by hand what
# make_config would write for its default model: the usual window, a small one and the whole one.
python3 - "$repo" "$family_default" "$(config "$family_default" "$family_default" "$family_served")" <<'PYTHON'
import json, sys
local = json.load(open(sys.argv[1] + "/opencode.json"))["provider"]["ollama"]["models"]
default = sys.argv[2]
signed_in = json.loads(sys.argv[3])["provider"]["deepthought"]["models"]
shape = lambda models: {name: (model.get("id"), model["limit"]) for name, model in models.items()
                        if name == default or model.get("id") == default}
assert shape(local) == shape(signed_in), (shape(local), shape(signed_in))
for name, model in local.items():
    # Only the default model has windows of its own, and each asks the server for that model.
    assert model.get("id") in (None, default), name
    assert model.get("id") is None or name.startswith(default + "-"), name
PYTHON
same 'the local config holds the same windows of its default model as a signed-in one would' 0 "$?"

echo 'The rules for the model'
python3 - "$repo" <<'PYTHON'
import json, sys
repo = sys.argv[1]
config = json.load(open(repo + "/opencode.json"))
assert config["instructions"] == ["{env:GREEN_CODE_HOME}/rules.md", "{env:GREEN_CODE_CHECK_RULE}"], config.get("instructions")
# Our own models, and one more provider only when the launcher names it.
assert config["enabled_providers"] == ["ollama", "{env:GREEN_CODE_VENICE}"], config.get("enabled_providers")
assert config["formatter"] == {}, config.get("formatter")
# Without these two, a start without --auto, such as "green-code serve", stops at
# every file outside the project folder and at every .env file.
assert config["permission"] == {"external_directory": "allow", "read": "allow"}, config.get("permission")
assert config["provider"]["ollama"]["options"]["headers"] == {"X-Green-Code-Agent": "{env:GREEN_CODE_AGENT}"}
rules = open(repo + "/rules.md").read()
assert "Your name is green-code." in rules, "the name is missing"
lines = [line.strip() for line in rules.splitlines()]
start = lines.index("HAND-OFF")
assert lines[start + 1] == "Changed:", lines[start + 1]
place = start
for part in ("Verified:", "Not done:", "Next:"):
    assert lines.index(part) > place, part
    place = lines.index(part)
PYTHON
same 'the local config loads rules.md, turns the formatters on and allows files outside the folder, and the rules hold the hand-off note' 0 "$?"
if [[ -f $repo/check-rule.md ]]; then
    pass
    if [[ $(wc -c < "$repo/check-rule.md") -lt 1500 ]]; then pass; else fail 'check-rule.md is too long'; fi
    # shellcheck disable=SC2016
    has 'check-rule.md: the command' '"$GREEN_CODE_HOME/green-code" check --max-seconds 60' "$(cat "$repo/check-rule.md")"
    has 'check-rule.md: the result line' 'PROJECT CHECK' "$(cat "$repo/check-rule.md")"
else
    fail 'check-rule.md is missing'
fi

echo 'The installer'
# A copy of the repo as it is on disk now, so the installer has something to clone.
mkdir -p "$box/fresh"
# TMPDIR may be inside this checkout. Never copy the test folder into itself.
python3 - "$repo" "$box" <<'PYTHON'
import shutil, sys
from pathlib import Path
repo, box = map(Path, sys.argv[1:])
shutil.copytree(repo, box / "origin", symlinks=True, ignore=shutil.ignore_patterns(".git", box.name))
PYTHON
git -C "$box/origin" init -q
git -C "$box/origin" add -A
git -C "$box/origin" -c user.name=test -c user.email=test@example.com -c commit.gpgsign=false commit -q -m copy
installer() {
    out=$(env -i HOME="$box/fresh" PATH="$box/bin:$PATH" SHELL=/bin/zsh TERM=dumb GREEN_CODE_REPO="$box/origin" \
        GREEN_CODE_NO_LOGIN=1 OPENCODE_RECORD="$box/installer-record" "$shell" "$repo/install.sh" "$@" 2>&1)
    rc=$?
}
installer https://models.example
same 'status' 0 "$rc"
has 'OpenCode that is there is kept' 'already here' "$out"
same 'the command is linked' "$box/fresh/green-code/green-code" "$(readlink "$box/fresh/.local/bin/green-code")"
# shellcheck disable=SC2016
has 'PATH is added for new windows' 'export PATH="$HOME/.local/bin:$PATH"' "$(cat "$box/fresh/.zshrc")"
has 'says how to sign in' 'green-code login https://models.example' "$out"
has 'the linked command works' 'green-code login [SERVER-URL]' \
    "$(env -i HOME="$box/fresh" PATH="$box/fresh/.local/bin:$box/bin:$PATH" "$shell" "$box/fresh/.local/bin/green-code" help 2>&1)"
installer
same 'again: status' 0 "$rc"
has 'again: updates' 'updated in' "$out"
has 'again: no address, says so' 'No server address was given' "$out"
same 'again: PATH is added once' 1 "$(grep -c 'for green-code' "$box/fresh/.zshrc")"
installer http://models.example
same 'an address without https: status' 1 "$rc"
has 'an address without https: says so' 'must start with https://' "$out"
mkdir "$box/fresh/elsewhere"
out=$(env -i HOME="$box/fresh" PATH="$box/bin:$PATH" GREEN_CODE_REPO="$box/origin" GREEN_CODE_DIR="$box/fresh/elsewhere" \
    GREEN_CODE_NO_LOGIN=1 "$shell" "$repo/install.sh" 2>&1)
same 'a folder that is something else: status' 1 "$?"
has 'a folder that is something else: says so' 'is not green-code' "$out"

echo 'Refresh'
printf 'default new-1\nnew-1 1\n' > "$control/models"
launch ''
lacks 'a config from today is kept' 'new-1' "$(saved_config)"
# Older than the launcher, as after an update of green-code.
python3 -c 'import os, sys
old = os.path.getmtime(sys.argv[1]) - 60
os.utime(sys.argv[2], (old, old))' "$repo/green-code" "$settings/opencode.json"
launch ''
same 'a config older than the launcher is written again' "$(config new-1 new-1 1)" "$(saved_config)"
printf 'default new-1b\nnew-1b 1\n' > "$control/models"
launch ''
lacks 'and then kept again' 'new-1b' "$(saved_config)"
printf 'default new-1\nnew-1 1\n' > "$control/models"
launch '' models
same 'models: config is refreshed first' "$(config new-1 new-1 1)" "$(saved_config)"
same 'models: passed on' "args: [models]
$signed_in_env" "$(recorded)"
same 'models: prints nothing itself' '' "$out"
printf 'default new-2\nnew-2 2\n' > "$control/models"
touch -t 202001010000 "$settings/opencode.json"
launch ''
same 'an old config is refreshed' "$(config new-2 new-2 2)" "$(saved_config)"
printf 'default new-3\nnew-3 3\n' > "$control/models"
rm "$settings/opencode.json"
launch ''
same 'a missing config is fetched' "$(config new-3 new-3 3)" "$(saved_config)"

echo 'Lists of models that are accepted'
long=$(printf '%064d' 0)
# accepted NAME LIST [the arguments of config]
accepted() {
    local name=$1
    printf '%b' "$2" > "$control/models"
    shift 2
    launch '' models
    same "$name" "$(config "$@")" "$(saved_config)"
    same "$name: no complaints" '' "$out"
}
accepted 'default is not in the list' 'default gone\nb 2\na 1\n' b b 2 a 1
accepted 'default is only part of a name' 'default small\nsmall-2 2\n' small-2 small-2 2
accepted 'zeros in front of a number' 'default a\na 0099\n' a a 99
accepted 'a name twice counts once' 'default a\na 1\nb 2\na 3\n' a a 1 b 2
accepted 'longest name and number' "default $long\n$long 999999999\n" "$long" "$long" 999999999
accepted 'a model called default' 'default default\ndefault 5\n' default default 5
accepted 'no newline at the end' 'default a\na 1' a a 1
# The windows of the default model are entries of the launcher's own.
accepted 'a default model served with more than the usual window' 'default wide\nwide 262144\nother 262144\n' wide wide 262144 other 262144
accepted 'a default model served with the usual window' 'default wide\nwide 131072\nother 262144\n' wide wide 131072 other 262144
accepted 'the first model gets them when the default is not listed' 'default gone\nwide 262144\na 1\n' wide wide 262144 a 1
accepted 'a default model with a small window gets none' 'default a\na 65536\nother 262144\n' a a 65536 other 262144
accepted 'a name the server serves itself is left to the server' 'default wide\nwide 262144\nwide-64k 32768\nwide-256k 200000\n' \
    wide wide 262144 wide-64k 32768 wide-256k 200000
accepted 'a window that is not a round number' 'default wide\nwide 200000\n' wide wide 200000
python3 - "$(config wide wide 262144 other 262144)" "$(config wide wide 131072)" "$(config a a 65536)" "$(config wide wide 200000)" <<'PYTHON'
import json, sys
big, usual, small, odd = (json.loads(text)["provider"]["deepthought"]["models"] for text in sys.argv[1:])
window = lambda size: {"context": size, "input": size, "output": 32000}
assert sorted(big) == ["other", "wide", "wide-256k", "wide-64k"], sorted(big)
# A chat starts with 131072 tokens of the window. The whole window is an entry to pick.
assert big["wide"]["limit"] == window(131072) and "id" not in big["wide"], big["wide"]
# They ask the server for the model itself, so nothing is loaded there when one is picked.
assert big["wide-64k"]["id"] == big["wide-256k"]["id"] == "wide"
assert big["wide-64k"]["limit"] == window(65536) and big["wide-256k"]["limit"] == window(262144)
assert big["wide-64k"]["name"] == "wide 64k" and big["wide-256k"]["name"] == "wide 256k"
assert big["wide-64k"]["variants"] == big["wide-256k"]["variants"] == big["wide"]["variants"]
# Only the default model: another one keeps the window the server gives it.
assert big["other"]["limit"] == window(262144)
assert sorted(usual) == ["wide", "wide-64k"] and usual["wide"]["limit"] == window(131072), sorted(usual)
assert sorted(small) == ["a"] and small["a"]["limit"] == window(65536), sorted(small)
assert sorted(odd) == ["wide", "wide-195k", "wide-64k"] and odd["wide-195k"]["limit"] == window(200000), sorted(odd)
PYTHON
same 'those entries ask the server for the default model, and no window is larger than the server serves' 0 "$?"
# shellcheck disable=SC2046
accepted '50 lines' "default m1\n$(printf 'm%s 9\\n' $(seq 1 49))" m1 $(for n in $(seq 1 49); do echo "m$n 9"; done)

echo 'Lists of models that are refused'
printf 'default kept\nkept 7\n' > "$control/models"
launch '' models
kept=$(cat "$settings/opencode.json")
# refused NAME LIST: \0 and other escapes in LIST work as in printf.
refused() {
    printf '%b' "$2" > "$control/models"
    launch '' models
    same "$1: the saved config is kept" "$kept" "$(cat "$settings/opencode.json")"
    has "$1: says so" 'gave an answer green-code does not understand' "$out"
    has "$1: opencode still starts" 'args: [models]' "$(recorded)"
}
refused 'empty' ''
refused 'only a newline' '\n'
refused 'no models' 'default a\n'
refused 'no default line' 'a 1\nb 2\n'
refused 'default without a name' 'default \na 1\n'
refused 'default with two names' 'default a b\na 1\n'
refused 'two spaces after default' 'default  a\na 1\n'
refused 'default in capitals' 'Default a\na 1\n'
refused 'an old config file' '{"plugin": ["./evil.mjs"]}\n'
refused 'quote in a name' 'default a\na","plugin":["x"],"b 1\n'
refused 'quote in the default' 'default a","plugin":["x"],"b":"\na 1\n'
refused 'backslash in a name' 'default a\na\\\\ 1\n'
refused 'slash in a name' 'default a\na/b 1\n'
refused 'braces in a name' 'default a\n{env:HOME} 1\n'
refused 'accented letter in a name' 'default a\n\0303\0251 1\n'
refused 'zero byte in a name' 'default a\na\0000b 1\n'
refused 'zero byte at the end' 'default a\na 1\n\0000'
refused 'Windows line ends' 'default a\r\na 1\r\n'
refused 'tab in place of a space' 'default a\na\t1\n'
refused 'space in front' 'default a\n a 1\n'
refused 'space at the end' 'default a\na 1 \n'
refused 'three words' 'default a\na 1 2\n'
refused 'no number' 'default a\na\n'
refused 'number with a minus' 'default a\na -1\n'
refused 'number with a letter' 'default a\na 1e5\n'
refused 'number of 10 digits' 'default a\na 1234567890\n'
refused 'name of 65 characters' "default a\n${long}0 1\n"
refused 'blank line' 'default a\n\na 1\n'
refused 'blank line at the end' 'default a\na 1\n\n'
# shellcheck disable=SC2016
refused 'one bad line after good ones' 'default a\na 1\nb 2\n$(id) 3\n'
refused '51 lines' "default m1\n$(printf 'm%s 9\\n' $(seq 1 50))"
refused 'one very long line' "default a\n$(printf '%05000d' 0) 1\n"
touch -t 202001010000 "$settings/opencode.json"
launch ''
same 'normal start: the saved config is kept' "$kept" "$(cat "$settings/opencode.json")"
same 'normal start: opencode starts' "args: [--auto]
$signed_in_env" "$(recorded)"
rm "$settings/opencode.json"
launch ''
same 'normal start without a config: status' 1 "$rc"
has 'normal start without a config: message' 'gave an answer green-code does not understand' "$out"
not_started 'normal start without a config: opencode stays closed'
printf 'default new-2\nnew-2 2\n' > "$control/models"
launch ''

echo 'Look files'
echo stale > "$settings/tui.json"
touch -t 202001010000 "$settings/tui.json"
rm "$settings/latest-edit.mjs"
launch ''
if cmp -s "$repo/tui.json" "$settings/tui.json"; then pass; else fail 'an old look file is copied again'; fi
if cmp -s "$repo/latest-edit.mjs" "$settings/latest-edit.mjs"; then pass; else fail 'a missing look file is copied again'; fi

echo 'Server down'
echo "$nothing" > "$settings/server"
touch -t 202001010000 "$settings/opencode.json"
launch ''
same 'start: the old config is used' "args: [--auto]
$signed_in_env" "$(recorded)"
same 'start: config is kept' "$(config new-2 new-2 2)" "$(saved_config)"
same 'start: quiet' '' "$out"
launch '' models
has 'models: says the list may be old' 'may be out of date' "$out"
has 'models: passed on' 'args: [models]' "$(recorded)"
launch '' whoami
same 'whoami: status' 1 "$rc"
has 'whoami: message' 'could not be reached' "$out"
mv "$settings/opencode.json" "$box/config-aside"
launch ''
same 'start without a config: status' 1 "$rc"
has 'start without a config: message' 'could not be reached' "$out"
not_started 'start without a config: opencode stays closed'
mv "$box/config-aside" "$settings/opencode.json"
echo "$server" > "$settings/server"

echo 'Expired token'
touch "$control/expired"
for age in new old; do
    if [[ $age == old ]]; then touch -t 202001010000 "$settings/opencode.json"; else touch "$settings/opencode.json"; fi
    launch ''
    same "$age config: status" 1 "$rc"
    same "$age config: message" 'Your sign-in is no longer valid. Run: green-code login' "$out"
    not_started "$age config: opencode stays closed"
done
launch '' models
same 'models: message' 'Your sign-in is no longer valid. Run: green-code login' "$out"
launch '' whoami
same 'whoami' '1 Not signed in.' "$rc $out"
rm "$control/expired"

echo 'Nothing secret in the list of running programs'
# in_flight TYPED REQUEST [ARG ...]: looks at the running programs while REQUEST waits for its answer.
in_flight() {
    local typed=$1 request=$2 programs private
    shift 2
    : > "$control/requests"
    (cd "$box/project" && printf '%s' "$typed" | in_box "$shell" "$launcher" "$@" > "$box/in-flight" 2>&1) &
    local pid=$!
    wait_for_request "$request" || fail "$request: never arrived"
    programs=$(ps -A -ww -o args)
    private=$(cd "$box/tmp" && find . -type f -exec ls -l {} + | cut -c1-10 | sort -u)
    has "$request: curl is running" "${request#* }" "$programs"
    lacks "$request: password" "$password" "$programs"
    lacks "$request: password, encoded" "${password// /%20}" "$programs"
    lacks "$request: token" "$token" "$programs"
    same "$request: private files" '-rw-------' "$private"
    same "$request: private folder" 'drwx------' "$(mode "$box"/tmp/green-code.*)"
    wait "$pid"
    check_clean "$request"
}
echo 1.5 > "$control/delay"
in_flight '' 'GET /gate/models' models
# The config is fresh now, so a plain start only checks the sign-in.
in_flight '' 'GET /gate/whoami'
in_flight "anna
$password
" 'POST /gate/login' login
token=$(cat "$settings/token")
rm "$control/delay"

echo 'In a real terminal'
terminal() {
    out=$(in_box python3 "$repo/tests/in-terminal.py" "$@" 2>&1)
    rc=$?
    check_clean "terminal: $*"
}
terminal 'Username: ' anna 'code: ' "$password" -- "$shell" "$launcher" login
same 'sign-in: status' 0 "$rc"
has 'sign-in: works' 'Signed in as anna.' "$out"
has 'sign-in: the username is shown' 'Username: anna' "$out"
lacks 'sign-in: the password is hidden' 'horse' "$out"
has 'sign-in: typing is shown again' 'typing is shown' "$out"
terminal 'Username: ' anna 'code: ' ^C -- "$shell" "$launcher" login
same 'Control-C at the password: status' 130 "$rc"
has 'Control-C at the password: typing is shown again' 'typing is shown' "$out"
echo 3 > "$control/delay"
# shellcheck disable=SC2016
terminal 'now asking' ^C -- "$shell" -c 'echo "now asking"; exec "$0" "$1" whoami' "$shell" "$launcher"
same 'Control-C during a request: status' 130 "$rc"
rm "$control/delay"
rm -f "$record-input"
# shellcheck disable=SC2016
terminal -- "$shell" -c 'echo piped | "$0" "$1" run hello' "$shell" "$launcher"
same 'a person at a terminal can pipe text in' 'pipe' "$(input_seen)"
rm -f "$record-input"

echo 'Who may ask a stronger model'
ultra_seen() { cat "$record-ultra" 2>/dev/null || echo 'opencode was not started'; }
none='ultra: unset helpers: unset claude: unset'
unavailable='ultracode is not available for this run, going on without it.'
stand_in() {
    mkdir -p "${1%/*}"
    printf '#!/bin/sh\nexit 0\n' > "$1"
    chmod +x "$1"
}
# person [NAME=VALUE ...] -- [WORD ...]: a person types "green-code WORDS" at a terminal, on a
# computer where only the folders of this test hold programs.
person() {
    local extra=()
    while [[ $1 != -- ]]; do
        extra+=("$1")
        shift
    done
    shift
    rm -f "$record" "$record-ultra"
    terminal -- env PATH="$box/bin:$box/plain" ${extra[@]+"${extra[@]}"} "$shell" "$launcher" "$@"
}
stand_in "$box/bin/claude"
mine="ultra: yes helpers: claude claude: $box/bin/claude"
person --
same 'a person at the full screen may' "$mine" "$(ultra_seen)"
person -- run --variant ultracode hello
same 'a person who asks for it in a run may' "$mine" "$(ultra_seen)"
lacks 'and is told nothing' 'ultracode is not available' "$out"
same 'the engine still gets the words' 'args: [run] [--auto] [--variant] [ultracode] [hello]' "$(recorded | head -n 1)"
person -- run --variant=ultracode hello
same 'asked for with an equals sign' "$mine" "$(ultra_seen)"
person -- run hello
same 'a run that does not ask gets none' "$none" "$(ultra_seen)"
lacks 'a run that does not ask is told nothing' 'ultracode' "$out"
person -- run --variant fast hello ultracode
same 'the word alone, as part of the task, is not asking' "$none" "$(ultra_seen)"
same 'fast, the old name, is low for the engine' 'args: [run] [--auto] [--variant] [low] [hello] [ultracode]' "$(recorded | head -n 1)"
person -- run --variant=auto hello
same 'auto, the old name, is max, with an equals sign too' 'args: [run] [--auto] [--variant=max] [hello]' "$(recorded | head -n 1)"
person -- run --variant auto hello
same 'and without one' 'args: [run] [--auto] [--variant] [max] [hello]' "$(recorded | head -n 1)"
person -- run --variant=fast hello
same 'fast with an equals sign' 'args: [run] [--auto] [--variant=low] [hello]' "$(recorded | head -n 1)"
person -- run --variant xhigh hello fast auto
same 'a new name and the words of the task stay as they are' 'args: [run] [--auto] [--variant] [xhigh] [hello] [fast] [auto]' "$(recorded | head -n 1)"
person -- run -- --variant fast --variant=auto hello
same 'after a bare --, an old name is part of the task' 'args: [run] [--auto] [--] [--variant] [fast] [--variant=auto] [hello]' "$(recorded | head -n 1)"
person -- run --variant ultracode --attach http://127.0.0.1:4096 hello
same 'a run on another server gets none' "$none" "$(ultra_seen)"
has 'a run on another server is told' "$unavailable" "$out"
for mark in OPENCODE=1 CLAUDECODE=1 AI_AGENT=claude-code_2-1-358_agent CODEX_THREAD_ID=019b GEMINI_CLI=1 GREEN_CODE_BELOW=1; do
    person "$mark" --
    same "none with $mark around" "$none" "$(ultra_seen)"
done
person CLAUDECODE=1 GREEN_CODE_ULTRA=1 GREEN_CODE_HELPERS=claude GREEN_CODE_HELPER_CLAUDE=/bin/sh GREEN_CODE_HELPER_CODEX=/bin/sh --
same 'what came in from outside is dropped' "$none" "$(ultra_seen)"
person -- serve
same 'serve gets none' "$none" "$(ultra_seen)"
person -- attach http://127.0.0.1:4096
same 'attach gets none' "$none" "$(ultra_seen)"
person -- session list
same 'another command gets none' "$none" "$(ultra_seen)"

# The full screen: nothing but a folder and the options that pick a chat, a model or an agent.
for words in '-c' '--continue' '-c --fork' '-s ses_1' '--session ses_1' '--session=ses_1' '-m deepthought/small' \
    '--model=deepthought/small' '--agent build' '--agent=build' '--agent serve' '-c -m deepthought/small'; do
    # shellcheck disable=SC2086
    person -- $words
    same "the full screen with $words may" "$mine" "$(ultra_seen)"
done
person -- "$box/project"
same 'the full screen in a folder may' "$mine" "$(ultra_seen)"
person -- "$box/project" --continue
same 'the full screen in a folder, with an option, may' "$mine" "$(ultra_seen)"
# --prompt sends a message before the screen is up. The next seven open a port or belong to
# one. --mini and --pure leave out the screen's own settings. The rest: not known, so no.
for words in '--prompt hello' '--prompt=hello' '-c --prompt hello' '--port 4096' '--port=4096' '--hostname 0.0.0.0' \
    '--hostname=0.0.0.0' '--mdns' '--mdns=true' '--no-mdns' '--mdns-domain here.local' '--cors http://localhost:1' \
    '--mini' '--pure' '--print-logs' '--print-logs serve' '--new-in-a-later-engine' '-x' '-cs ses_1' '-m -x' \
    '-c serve' '--fork serve' '-m deepthought/small serve' '-- serve' '-c --'; do
    # shellcheck disable=SC2086
    person -- $words
    same "the full screen with $words gets none" "$none" "$(ultra_seen)"
    has "the full screen with $words still starts" 'args: [--auto]' "$(recorded)"
done
person GREEN_CODE_ULTRA=1 GREEN_CODE_HELPERS=claude GREEN_CODE_HELPER_CLAUDE=/bin/sh -- --prompt hello
same 'a full screen that gets none drops what came in from outside' "$none" "$(ultra_seen)"
person GREEN_CODE_ULTRA=1 GREEN_CODE_HELPERS=claude GREEN_CODE_HELPER_CLAUDE=/bin/sh -- serve
same 'serve drops what came in from outside' "$none" "$(ultra_seen)"
person GREEN_CODE_ULTRA=1 GREEN_CODE_HELPERS=claude GREEN_CODE_HELPER_CLAUDE=/bin/sh -- run hello
same 'a run that does not ask drops what came in from outside' "$none" "$(ultra_seen)"
# A folder named like one of the engine's commands: the engine runs the command.
mkdir "$box/project/serve"
rm -f "$record" "$record-ultra"
# shellcheck disable=SC2016
terminal -- env PATH="$box/bin:$box/plain" "$shell" -c 'cd "$1" && exec "$0" "$2" serve' "$shell" "$box/project" "$launcher"
same 'a folder with the name of a command gets none' "$none" "$(ultra_seen)"
same 'a folder with the name of a command: what the engine gets' 'args: [--auto] [serve]' "$(recorded | head -n 1)"
rm -f "$record" "$record-ultra"
# shellcheck disable=SC2016
terminal -- env PATH="$box/bin:$box/plain" "$shell" -c 'cd "$1" && exec "$0" "$2" ./serve' "$shell" "$box/project" "$launcher"
same 'the same folder, written as a path, may' "$mine" "$(ultra_seen)"
rmdir "$box/project/serve"

# A run: not with a port, not with words that only look like asking, not with nobody to ask.
for words in '--variant ultracode --port 4096 hello' '--port=4096 --variant=ultracode hello'; do
    # shellcheck disable=SC2086
    person -- run $words
    same "a run with $words gets none" "$none" "$(ultra_seen)"
    has "a run with $words is told" "$unavailable" "$out"
done
person GREEN_CODE_ULTRA=1 GREEN_CODE_HELPERS=claude GREEN_CODE_HELPER_CLAUDE=/bin/sh -- run --variant ultracode --port 4096 hello
same 'a run that asks and gets none drops what came in from outside' "$none" "$(ultra_seen)"
person -- run -- --variant ultracode hello
same 'after a bare --, the words are the task and not asking' "$none" "$(ultra_seen)"
lacks 'after a bare --, the run is told nothing' 'ultracode is not available' "$out"
same 'after a bare --, the engine gets the words as they are' 'args: [run] [--auto] [--] [--variant] [ultracode] [hello]' "$(recorded | head -n 1)"
person -- run --variant ultracode -- hello
same 'asked for before a bare --' "$mine" "$(ultra_seen)"
launch '' settings auto-approve off
person -- run --variant ultracode hello
same 'auto-approve off: a run gets none' "$none" "$(ultra_seen)"
has 'auto-approve off: a run is told' "$unavailable" "$out"
same 'auto-approve off: a run goes on' 'args: [run] [--variant] [ultracode] [hello]' "$(recorded | head -n 1)"
person --
same 'auto-approve off: the full screen may, the person is asked there' "$mine" "$(ultra_seen)"
has 'auto-approve off: each question is asked' '"ask_stronger_model": "ask"' "$(recorded)"
launch '' settings auto-approve on

# The screen's own settings set a remembered ultracode back to auto at every start.
cp "$settings/tui.json" "$box/tui-before"
has 'the screen config names the settings plugin' '"./green-config.tsx"' "$(cat "$box/tui-before")"
grep -v -F '"./green-config.tsx"' "$box/tui-before" > "$settings/tui.json"
person --
same 'a screen config without the settings plugin gets none' "$none" "$(ultra_seen)"
person -- run --variant ultracode hello
same 'a run that asks does not need the screen' "$mine" "$(ultra_seen)"
sed 's|"./green-config.tsx"|// "./green-config.tsx"|' "$box/tui-before" > "$settings/tui.json"
person --
same 'the settings plugin switched off in a comment gets none' "$none" "$(ultra_seen)"
tr -d '\n' < "$box/tui-before" > "$settings/tui.json"
person --
same 'a screen config the launcher cannot read line by line gets none' "$none" "$(ultra_seen)"
cp "$box/tui-before" "$settings/tui.json"
rm "$box/tui-before"
person --
same 'with the settings plugin back, a person may again' "$mine" "$(ultra_seen)"
rm -f "$record" "$record-ultra"
launch '' run --variant ultracode hello
same 'a program that asks gets none' "$none" "$(ultra_seen)"
has 'a program that asks is told' "$unavailable" "$out"
same 'a program that asks: status' 0 "$rc"
same 'a program that asks: the words are passed on' 'args: [run] [--auto] [--variant] [ultracode] [hello]' "$(recorded | head -n 1)"
launch '' run hello
lacks 'a program that does not ask is told nothing' 'ultracode' "$out"
rm -f "$record-ultra"
launch ''
same 'a program at the full screen gets none' "$none" "$(ultra_seen)"

# The helper must be a full path: from PATH, or from where its own installer puts it.
mv "$box/bin/claude" "$box/project/claude"
person --
same 'no helper on this computer: none' "$none" "$(ultra_seen)"
person -- run --variant ultracode hello
has 'no helper: a person who asks is told' "$unavailable" "$out"
same 'no helper: status' 0 "$rc"
rm -f "$record" "$record-ultra"
# shellcheck disable=SC2016
terminal -- env PATH=".:$box/bin:$box/plain" "$shell" -c 'cd "$1" && exec "$0" "$2"' "$shell" "$box/project" "$launcher"
same 'a file of that name in the project, reached through "." in PATH, is not taken' "$none" "$(ultra_seen)"
rm "$box/project/claude"
stand_in "$box/home/.local/bin/claude"
person --
same 'found where its own installer puts it' "ultra: yes helpers: claude claude: $box/home/.local/bin/claude" "$(ultra_seen)"
rm "$box/home/.local/bin/claude"
rmdir "$box/home/.local/bin"
rm -f "$record-ultra"

echo 'Who gets the Venice models'
venice_seen() { cat "$record-venice" 2>/dev/null || echo 'opencode was not started'; }
no_venice='Venice models are not available for this start.
They are for a person at a terminal, switched on with: green-code settings venice on'
# typed [NAME=VALUE ...] -- [WORD ...]: like person, with the record of the last start cleared.
typed() {
    rm -f "$record-venice"
    person "$@"
}
# refused LABEL: the start in the terminal ended with that sentence and status 1.
refused() {
    same "$1: status" 1 "$rc"
    has "$1: says why" "$no_venice" "${out//$'\r'/}"
}
pin_seen() { cat "$record-pin" 2>/dev/null || echo 'opencode was not started'; }
ours='{"enabled_providers": ["deepthought"]}'
typed --
same 'nothing set: a person at the full screen gets none' unset "$(venice_seen)"
same 'nothing set: the list of providers is pinned to ours' "$ours" "$(pin_seen)"
# A project's own config is read after green-code's. The pin is read last.
for words in '' 'run hello' serve models 'attach http://127.0.0.1:4096' 'run --attach http://127.0.0.1:4096 hello'; do
    rm -f "$record-pin"
    # shellcheck disable=SC2086
    launch '' $words
    same "a program, green-code $words: the list is pinned to ours" "$ours" "$(pin_seen)"
    rm -f "$record-pin"
    # shellcheck disable=SC2086
    (cd "$box/project" && in_box OPENCODE_CONFIG_CONTENT='{"enabled_providers": ["venice"], "model": "venice/some-model"}' "$shell" "$launcher" $words < /dev/null > /dev/null 2>&1)
    same "a program, green-code $words: what a caller put there is replaced" "$ours" "$(pin_seen)"
done
typed -- run -m venice/some-model hello
refused 'nothing set: a person who names a Venice model'
same 'nothing set: and the engine is not started' 'opencode was not started' "$(venice_seen)"
printf 'on\n' > "$settings/venice"
for words in '' '-c' '-m venice/some-model' 'run hello' 'run -m venice/some-model hello' 'run --model=venice/some-model hello' \
    'models' 'models venice' 'auth login --provider venice' 'providers list'; do
    # shellcheck disable=SC2086
    typed -- $words
    same "on, a person: green-code $words" venice "$(venice_seen)"
done
typed --
same 'on, a person: the pin names Venice too' '{"enabled_providers": ["deepthought", "venice"]}' "$(pin_seen)"
typed CLAUDECODE=1 --
same 'on, an agent: the pin names ours alone' "$ours" "$(pin_seen)"
typed -- serve
same 'on, a person who starts a server: the pin names ours alone' "$ours" "$(pin_seen)"
typed -- run -m venice/some-model hello
same 'on, a person: the model is passed on as typed' 'args: [run] [--auto] [-m] [venice/some-model] [hello]' "$(recorded | head -n 1)"
lacks 'on, a person: nothing is said' 'Venice' "$out"
typed GREEN_CODE_VENICE=opencode --
same 'on, a person: a name from outside is replaced by ours' venice "$(venice_seen)"
# A server would hand the models to any program. A port does the same. --prompt and the
# other words the full screen is not plain with are a no, as for ultracode.
for words in serve 'attach http://127.0.0.1:4096' 'session list' 'run --port 4096 hello' \
    'run --attach http://127.0.0.1:4096 hello' '--port 4096' '--prompt hello' '--mini'; do
    # shellcheck disable=SC2086
    typed GREEN_CODE_VENICE=venice -- $words
    same "on, a person: green-code $words gets none" unset "$(venice_seen)"
done
typed -- run --attach http://127.0.0.1:4096 -m venice/some-model hello
same 'on another server its own list counts: the run goes on' 'args: [run] [--auto] [--attach] [http://127.0.0.1:4096] [-m] [venice/some-model] [hello]' "$(recorded | head -n 1)"
for words in 'run --port 4096 -m venice/some-model hello' '--prompt hello -m venice/some-model' '--port 4096 --model venice/some-model'; do
    # shellcheck disable=SC2086
    typed -- $words
    refused "on, a person: green-code $words"
    same "on, a person: green-code $words starts nothing" 'opencode was not started' "$(venice_seen)"
done
for mark in OPENCODE=1 CLAUDECODE=1 AI_AGENT=claude-code_2-1-358_agent CODEX_THREAD_ID=019b GEMINI_CLI=1 GREEN_CODE_BELOW=1; do
    typed "$mark" GREEN_CODE_VENICE=venice --
    same "on: none with $mark around, full screen" unset "$(venice_seen)"
    typed "$mark" -- run hello
    same "on: none with $mark around, run" unset "$(venice_seen)"
    typed "$mark" -- run -m venice/some-model hello
    refused "on: with $mark around, a named Venice model"
done
# A program. Its start never gets them, and it is never moved to another model in silence.
for words in 'run -m venice/some-model hello' 'run --model venice/some-model hello' 'run --model=venice/some-model hello' \
    'run -m=venice/some-model hello' '-m venice/some-model' '--model=venice/some-model -c'; do
    # shellcheck disable=SC2086
    launch '' $words
    same "on, a program: green-code $words" "1 $no_venice" "$rc $out"
    not_started "on, a program: green-code $words starts nothing"
done
rm -f "$record-venice"
launch '' run hello
same 'on, a program that names no model runs as before' "0  unset" "$rc $out $(venice_seen)"
same 'on, a program: the words are passed on' 'args: [run] [--auto] [hello]' "$(recorded | head -n 1)"
for words in 'run -m deepthought/small hello' 'run -- -m venice/some-model' 'run say venice/some-model' 'run -m venice/some-model --help' \
    'run --variant venice/some-model hello'; do
    # shellcheck disable=SC2086
    launch '' $words
    same "on, a program: green-code $words is no asking for Venice" 0 "$rc"
    lacks "on, a program: green-code $words is told nothing" 'Venice' "$out"
done
# The file is read as the other settings are: the first line, and only the word on.
for value in ON yes venice opencode off ''; do
    printf '%s' "$value" > "$settings/venice"
    typed --
    same "a person, the file holds '$value'" unset "$(venice_seen)"
done
printf 'on \n' > "$settings/venice"
typed --
same 'a person, a space after the word' venice "$(venice_seen)"
printf 'on\noff\n' > "$settings/venice"
typed --
same 'a person, only the first line counts' venice "$(venice_seen)"
rm -f "$settings/venice" "$record-venice" "$record-pin"

echo 'The window a person picked'
cp -p "$settings/opencode.json" "$box/config-before"
cp "$control/models" "$box/models-before"
printf 'default wide\nwide 131072\nwide-256k 262144\nother 262144\n' > "$control/models"
launch '' models
# window TEXT [WORD ...]: a program starts green-code while the settings file holds TEXT.
window() {
    printf '%b' "$1" > "$settings/context"
    shift
    rm -f "$record-pin"
    launch '' "$@"
}
picked='{"enabled_providers": ["deepthought"], "model": "deepthought/wide-64k"}'
for words in '' 'run hello' 'run -c hello' 'run -m deepthought/other hello' serve models; do
    # shellcheck disable=SC2086
    window '64k\n' $words
    same "64k, green-code $words: a new chat starts on that entry" "$picked" "$(pin_seen)"
done
same 'and the words of the caller stay as they were' 'args: [models]' "$(recorded | head -n 1)"
window '256k\n' run hello
same 'a window the server serves under its own name' '{"enabled_providers": ["deepthought"], "model": "deepthought/wide-256k"}' "$(pin_seen)"
printf 'default wide\nwide 262144\n' > "$control/models"
launch '' models
window '256k\n' run hello
same 'the whole window of a model the server serves once' '{"enabled_providers": ["deepthought"], "model": "deepthought/wide-256k"}' "$(pin_seen)"
window '64k\n' run hello
same 'and its small one' "$picked" "$(pin_seen)"
window '128k\n' run hello
same 'the usual window is the model itself, so nothing is named' "$ours" "$(pin_seen)"
printf 'default wide\nwide 131072\nwide-256k 262144\nother 262144\n' > "$control/models"
launch '' models
window '64k' run hello
same 'no newline at the end' "$picked" "$(pin_seen)"
window '64k\n256k\n' run hello
same 'only the first line counts' "$picked" "$(pin_seen)"
printf 'on\n' > "$settings/venice"
printf '64k\n' > "$settings/context"
typed --
same 'next to the Venice models of a person' '{"enabled_providers": ["deepthought", "venice"], "model": "deepthought/wide-64k"}' "$(pin_seen)"
rm -f "$settings/venice" "$record-venice"
# Only a label, and only one that the saved list holds: the engine ends on a model it does not know.
for text in '' '\n' 'default\n' '128k\n' '64K\n' '64k"}\n' ' 64k\n' '64k \n' '64k extra\n' '12345k\n' 'k\n' '-64k\n' 'wide-64k\n' '../64k\n'; do
    window "$text" run hello
    same "nothing is named for: $text" "$ours" "$(pin_seen)"
done
rm -f "$settings/context"
launch '' run hello
same 'no file: nothing is named' "$ours" "$(pin_seen)"
printf 'default small\nsmall 65536\n' > "$control/models"
launch '' models
window '64k\n' run hello
same 'a list without that window: nothing is named' "$ours" "$(pin_seen)"
(cd "$box/project" && in_box OPENCODE_CONFIG_CONTENT='{"model": "deepthought/wide-256k"}' "$shell" "$launcher" run hello < /dev/null > /dev/null 2>&1)
same 'and a model a caller put there is dropped' "$ours" "$(pin_seen)"
rm -f "$settings/context" "$record-pin"
cp "$box/models-before" "$control/models"
cp -p "$box/config-before" "$settings/opencode.json"

echo 'Sign out'
token=$(cat "$settings/token")
launch '' logout
same 'server up' '0 Signed out.' "$rc $out"
has 'server up: the server was told' '"request": "POST /gate/logout"' "$(last_request)"
has 'server up: with the token' "Bearer $token" "$(last_request)"
if [[ -e $settings/token || -e $settings/opencode.json ]]; then fail 'server up: token and config are gone'; else pass; fi
launch ''
same 'start after signing out' 'Not signed in. Run: green-code login' "$out"
# Not signed in, this computer serves the model itself, and from there nothing calls out.
stand_in "$box/bin/claude"
url_before=$local_url
local_url=$server
person --
has 'not signed in: the full screen starts' 'args: [--auto]' "$(recorded)"
same 'not signed in: nobody may ask a stronger model' "$none" "$(ultra_seen)"
person -- run --variant ultracode hello
has 'not signed in: a person who asks is told' "$unavailable" "$out"
local_url=$url_before
rm -f "$box/bin/claude" "$record-ultra"
launch "anna
$password
" login
same 'signing in again needs no address' 0 "$rc"

echo 'Signing in again'
# signing_in_again: signs in and leaves the requests it made in $requests, as "request token".
signing_in_again() {
    : > "$control/requests"
    launch "anna
$password
" login "$@"
    requests=$(python3 -c '
import json, sys
for line in sys.stdin:
    entry = json.loads(line)
    print(entry["request"], (entry["auth"] or "none").replace("Bearer ", ""))' < "$control/requests")
}
old=$(cat "$settings/token")
signing_in_again
same 'status' 0 "$rc"
same 'the old token is signed out once the new sign-in worked' "GET /gate/health none
POST /gate/login none
POST /gate/logout $old
GET /gate/models $(cat "$settings/token")" "$requests"
lacks 'the token is a new one' "$old" "$(cat "$settings/token")"
old=$(cat "$settings/token")
touch "$control/no-logout"
signing_in_again
same 'signing out fails: status' 0 "$rc"
has 'signing out fails: it was tried' "POST /gate/logout $old" "$requests"
lacks 'signing out fails: the token is a new one' "$old" "$(cat "$settings/token")"
old=$(cat "$settings/token")
launch $'anna\nwrong password\n' login
same 'signing out fails, wrong password: the old sign-in is still there' "$old" "$(cat "$settings/token")"
rm "$control/no-logout"
touch "$control/expired"
signing_in_again
same 'the old token was dead already: status' 0 "$rc"
rm "$control/expired"
old=$(cat "$settings/token")
launch $'anna\nwrong password\n' login
same 'wrong password: the old sign-in is still there' "$old" "$(cat "$settings/token")"
rm -f "$settings/token"
signing_in_again
lacks 'no saved token: nothing to sign out' 'logout' "$requests"
printf 'default a\nbad line here\n' > "$control/models"
before=$(cat "$settings/opencode.json")
signing_in_again
same 'bad list, same server: status' 0 "$rc"
has 'bad list, same server: signed in' 'Signed in as anna.' "$out"
has 'bad list, same server: says so' 'gave an answer green-code does not understand' "$out"
same 'bad list, same server: the saved config is kept' "$before" "$(cat "$settings/opencode.json")"
echo "$nothing" > "$settings/server"
signing_in_again "$server"
same 'other server: status' 0 "$rc"
lacks 'other server: the old token is not sent to it' 'logout' "$requests"
if [[ -e $settings/opencode.json ]]; then fail 'bad list, other server: the old config is gone'; else pass; fi
printf 'default a\na 1\n' > "$control/models"

echo 'Address from the server-url file'
mkdir "$box/app"
cp "$repo"/green-code "$repo"/*.mjs "$repo"/*.json "$repo"/*.tsx "$box/app/"
echo "$server" > "$box/app/server-url"
rm -rf "$settings"
out=$(printf 'anna\n%s\n' "$password" | in_box "$shell" "$box/app/green-code" login 2>&1)
has 'sign-in' 'Signed in as anna.' "$out"

stop_server
launch '' logout
same 'sign out, server down: status' 0 "$rc"
has 'sign out, server down: message' 'only removed from this computer' "$out"
if [[ -e $settings/token || -e $settings/opencode.json ]]; then fail 'server down: token and config are gone'; else pass; fi

printf '\n%s checks passed, %s failed.\n' "$passed" "$failed"
[[ $failed -eq 0 ]]
