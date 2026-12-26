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

# Odd spacing and no newline at the end, to prove that it is saved byte for byte.
printf '{ "plugin": ["./local-sampling.mjs"],\r\n\t"provider": {"deepthought": {"options": {"apiKey": "{env:GREEN_CODE_TOKEN}"}}} }  ' > "$control/config.json"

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
    launch $'anna\ncorrect horse battery\n' login "$address"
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
launch 'anna' login
same 'input ends early: status' 1 "$rc"
has 'input ends early: message' 'Sign-in stopped.' "$out"
same 'the old sign-in is still there' "$before" "$(cat "$settings/token")"

echo 'Normal sign-in'
launch $'anna\ncorrect horse battery\n' login "$server"
same 'status' 0 "$rc"
has 'signed in' 'Signed in as anna.' "$out"
token=$(cat "$settings/token")
same 'token file mode' '-rw-------' "$(mode "$settings/token")"
same 'folder mode' 'drwx------' "$(mode "$settings")"
if cmp -s "$control/config.json" "$settings/opencode.json"; then pass; else fail 'config is saved byte for byte'; fi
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
printf '{"new": 1}' > "$control/config.json"
launch ''
lacks 'a config from today is kept' 'new' "$(cat "$settings/opencode.json")"
launch '' models
same 'models: config is refreshed first' '{"new": 1}' "$(cat "$settings/opencode.json")"
same 'models: passed on' "args: [models]
$signed_in_env" "$(recorded)"
printf '{"new": 2}' > "$control/config.json"
touch -t 202001010000 "$settings/opencode.json"
launch ''
same 'an old config is refreshed' '{"new": 2}' "$(cat "$settings/opencode.json")"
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
same 'start: config is kept' '{"new": 2}' "$(cat "$settings/opencode.json")"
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
    lacks "$request: password" 'correct horse battery' "$programs"
    lacks "$request: password, encoded" 'horse%20battery' "$programs"
    lacks "$request: token" "$token" "$programs"
    same "$request: private files" '-rw-------' "$private"
    same "$request: private folder" 'drwx------' "$(mode "$box"/tmp/green-code.*)"
    wait "$pid"
    check_clean "$request"
}
echo 1.5 > "$control/delay"
in_flight '' 'GET /gate/opencode.json' models
# The config is fresh now, so a plain start only checks the sign-in.
in_flight '' 'GET /gate/whoami'
in_flight $'anna\ncorrect horse battery\n' 'POST /gate/login' login
token=$(cat "$settings/token")
rm "$control/delay"

echo 'In a real terminal'
terminal() {
    out=$(in_box python3 "$repo/tests/in-terminal.py" "$@" 2>&1)
    rc=$?
    check_clean "terminal: $*"
}
terminal 'Username: ' anna 'code: ' 'correct horse battery' -- "$shell" "$launcher" login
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
launch $'anna\ncorrect horse battery\n' login
same 'signing in again needs no address' 0 "$rc"

echo 'Address from the server-url file'
mkdir "$box/app"
cp "$repo"/green-code "$repo"/*.mjs "$repo"/*.json "$repo"/*.tsx "$box/app/"
echo "$server" > "$box/app/server-url"
rm -rf "$settings"
out=$(printf 'anna\ncorrect horse battery\n' | in_box "$shell" "$box/app/green-code" login 2>&1)
has 'sign-in' 'Signed in as anna.' "$out"

stop_server
launch '' logout
same 'sign out, server down: status' 0 "$rc"
has 'sign out, server down: message' 'only removed from this computer' "$out"
if [[ -e $settings/token || -e $settings/opencode.json ]]; then fail 'server down: token and config are gone'; else pass; fi

printf '\n%s checks passed, %s failed.\n' "$passed" "$failed"
[[ $failed -eq 0 ]]
