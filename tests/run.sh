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
{
    echo "args:$(printf ' [%s]' "$@")"
    echo "token: ${GREEN_CODE_TOKEN-none}"
    echo "config: ${OPENCODE_CONFIG-none}"
    echo "tui: ${OPENCODE_TUI_CONFIG-none}"
    echo "umask: $(umask)"
} > "$OPENCODE_RECORD"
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
    "model": "deepthought/" + default,
    "provider": {"deepthought": {
        "name": "Deep Thought",
        "npm": "@ai-sdk/openai-compatible",
        "options": {"baseURL": server + "/v1", "apiKey": "{env:GREEN_CODE_TOKEN}"},
        "models": {name: {"name": name, "tool_call": True, "reasoning": True, "temperature": True,
                          "limit": {"context": int(context), "output": 8192}}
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
    has "$word: mentions OpenCode" 'Everything else goes straight to OpenCode' "$out"
    not_started "$word: opencode stays closed"
done

echo 'Local way'
local_url=$server
local_env="token: none
config: $repo/opencode.json
tui: $repo/tui.json
umask: $(umask)"
launch ''
same 'start' "args: [--auto]
$local_env" "$(recorded)"
launch '' run 'fix the test' --model x
same 'run' "args: [run] [--auto] [fix the test] [--model] [x]
$local_env" "$(recorded)"
launch '' "$box/project"
same 'folder' "args: [--auto] [$box/project]
$local_env" "$(recorded)"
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
for name in local-sampling.mjs tui.json follow-edits.tsx latest-edit.mjs; do
    if cmp -s "$repo/$name" "$settings/$name"; then pass; else fail "$name is copied"; fi
done
same 'nothing else in the folder' 'follow-edits.tsx latest-edit.mjs local-sampling.mjs opencode.json server token tui.json ' \
    "$(cd "$settings" && printf '%s ' *)"
launch '' whoami
same 'whoami' "0 anna on $server" "$rc $out"

echo 'Start when signed in'
signed_in_env="token: $token
config: $settings/opencode.json
tui: $settings/tui.json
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

echo 'Refresh'
printf 'default new-1\nnew-1 1\n' > "$control/models"
launch ''
lacks 'a config from today is kept' 'new-1' "$(saved_config)"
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
