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
EOF
chmod +x "$box/bin/opencode"

# config DEFAULT [NAME CONTEXT ...]: the config the launcher should write.
config() {
    # shellcheck disable=SC2016
    python3 -c '
import json, sys
server, default, models = sys.argv[1], sys.argv[2], sys.argv[3:]
print(json.dumps({
    "$schema": "https://opencode.ai/config.json",
    "plugin": ["./local-sampling.mjs"],
    "instructions": ["{env:GREEN_CODE_HOME}/rules.md"],
    "formatter": {},
    "permission": {"external_directory": "allow", "read": "allow"},
    "mcp": {"chrome": {"type": "local", "command": ["{env:GREEN_CODE_HOME}/browser-mcp"],
                       "enabled": False, "timeout": 120000}},
    "enabled_providers": ["deepthought"],
    "model": "deepthought/" + default,
    "provider": {"deepthought": {
        "name": "Deep Thought",
        "npm": "@ai-sdk/openai-compatible",
        "options": {"baseURL": server + "/v1", "apiKey": "{env:GREEN_CODE_TOKEN}",
                    "headers": {"X-Green-Code-Agent": "{env:GREEN_CODE_AGENT}"}},
        "models": {name: {"name": name, "tool_call": True, "reasoning": True, "temperature": True,
                          "limit": {"context": int(context), "output": 8192},
                          "variants": {"auto": {}, "fast": {"reasoningEffort": "none"}}}
                   for name, context in zip(models[::2], models[1::2])},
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
        TERM="${TERM:-dumb}" GREEN_CODE_LOCAL_URL="$local_url" OPENCODE_RECORD="$record" "$@"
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
    has "$word: for agents" 'green-code run --format json "TASK"' "$out"
    has "$word: hand-off note" 'starts with the line HAND-OFF' "$out"
    has "$word: standard input" 'some-command | green-code run --stdin "explain this"' "$out"
    has "$word: settings" 'green-code settings auto-approve on|off' "$out"
    not_started "$word: opencode stays closed"
done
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

echo 'The engine must not update itself'
update_seen() { cat "$record-update" 2>/dev/null || echo 'opencode was not started'; }
for words in '' 'run hello' serve 'attach http://127.0.0.1:4096' models 'session list' "$box/project" '--continue'; do
    rm -f "$record-update"
    # shellcheck disable=SC2086
    launch '' $words
    same "updates are off for: green-code $words" 1 "$(update_seen)"
done
rm -f "$record-update"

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

echo 'The auto-approve setting'
launch '' settings
same 'settings: on when nothing is set' '0 auto-approve  on' "$rc $out"
launch '' settings auto-approve off
same 'off: status' 0 "$rc"
has 'off: says what changes' 'auto-approve is off. The model asks before' "$out"
has 'off: says what happens without a screen' 'the answer is no' "$out"
same 'off: saved' 'off' "$(cat "$settings/auto-approve")"
same 'off: file mode' '-rw-------' "$(mode "$settings/auto-approve")"
same 'off: folder mode' 'drwx------' "$(mode "$settings")"
launch '' settings
same 'settings: shows off' 'auto-approve  off' "$out"
launch '' run 'fix the test'
has 'off, run: no --auto' 'args: [run] [fix the test]' "$(recorded)"
has 'off, run: the model has to ask' 'permission: {"edit": "ask", "bash": "ask", "webfetch": "ask", "external_directory": "ask"}' "$(recorded)"
launch ''
has 'off, start: no --auto' 'args: []' "$(recorded)"
launch '' settings auto-approve on
has 'on: says so' 'auto-approve is on' "$out"
launch '' run 'fix the test'
has 'on, run: --auto again' 'args: [run] [--auto] [fix the test]' "$(recorded)"
has 'on, run: nothing asks' 'permission: none' "$(recorded)"
launch '' settings auto-approve maybe
same 'a wrong value: status' 1 "$rc"
has 'a wrong value: says how' 'It can be on or off.' "$out"
same 'a wrong value: the setting stays' 'on' "$(cat "$settings/auto-approve")"
launch '' settings auto-approve
same 'no value: status' 1 "$rc"
launch '' settings colour blue
same 'an unknown setting: status' 1 "$rc"
has 'an unknown setting: says which there are' 'The only setting is auto-approve.' "$out"
not_started 'settings: opencode stays closed'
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
for name in local-sampling.mjs tui.json follow-edits.tsx latest-edit.mjs chrome-toggle.mjs green-look.tsx look-state.mjs buddy.json phosphor.json \
    green-attached.tsx attached-state.mjs agents.json green-config.tsx config-state.mjs; do
    if cmp -s "$repo/$name" "$settings/$name"; then pass; else fail "$name is copied"; fi
done
same 'nothing else in the folder' 'agents.json attached attached-state.mjs buddy.json chrome-toggle.mjs config-state.mjs follow-edits.tsx green-attached.tsx green-config.tsx green-look.tsx latest-edit.mjs local-sampling.mjs look-state.mjs opencode.json phosphor.json server token tui.json user ' \
    "$(cd "$settings" && printf '%s ' *)"
launch '' whoami
same 'whoami' "0 anna on $server" "$rc $out"

echo 'Start when signed in'
signed_in_env="token: $token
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
if out=$(python3 "$repo/tests/marks.py" "$repo/agents.json" 2>&1); then pass; else fail 'the marks in agents.json' "$out"; fi
if command -v node > /dev/null 2>&1; then
    if out=$(node --test "$repo/tests/look-state.test.mjs" 2>&1); then pass; else fail 'tests/look-state.test.mjs' "$out"; fi
    if out=$(node --test "$repo/tests/attached-state.test.mjs" 2>&1); then pass; else fail 'tests/attached-state.test.mjs' "$out"; fi
    if out=$(node --test "$repo/tests/config-state.test.mjs" 2>&1); then pass; else fail 'tests/config-state.test.mjs' "$out"; fi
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
same 'the Claude folder is untouched' "$before" "$(claude_files)"
launch ''
has 'the kit is passed on' "kit: $settings/kit" "$(recorded)"

printf '+browser-only\n+pricing\n' > "$settings/import-skip"
rm "$claude/commands/bare.md"
launch '' import
same 'a + line brings it in anyway' '{"skill": {"old": "deny"}}' "$(kit_part permission)"
same 'the kit is rebuilt, not added to' 'extra.md pricing.md short.md ' "$(cd "$settings/kit/commands" && printf '%s ' *)"
same 'no spare folders left' 'kit ' "$(cd "$settings" && printf '%s ' kit*)"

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
    assert model["variants"] == {"auto": {}, "fast": {"reasoningEffort": "none"}}, name
PYTHON
same 'the local config holds the browser tools, switched off, and both efforts' 0 "$?"

echo 'The rules for the model'
python3 - "$repo" <<'PYTHON'
import json, sys
repo = sys.argv[1]
config = json.load(open(repo + "/opencode.json"))
assert config["instructions"] == ["{env:GREEN_CODE_HOME}/rules.md"], config.get("instructions")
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

echo 'The installer'
# A copy of the repo as it is on disk now, so the installer has something to clone.
mkdir -p "$box/origin" "$box/fresh"
cp -R "$repo/." "$box/origin/"
rm -rf "$box/origin/.git"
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

echo 'Sign out'
token=$(cat "$settings/token")
launch '' logout
same 'server up' '0 Signed out.' "$rc $out"
has 'server up: the server was told' '"request": "POST /gate/logout"' "$(last_request)"
has 'server up: with the token' "Bearer $token" "$(last_request)"
if [[ -e $settings/token || -e $settings/opencode.json ]]; then fail 'server up: token and config are gone'; else pass; fi
launch ''
same 'start after signing out' 'Not signed in. Run: green-code login' "$out"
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
