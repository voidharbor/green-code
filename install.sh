#!/usr/bin/env bash
# Sets up green-code on a Mac or a Linux computer. Safe to run again: it updates.
#
#   curl -fsSL https://raw.githubusercontent.com/voidharbor/green-code/main/install.sh | bash -s -- https://THE-ADDRESS
#
# THE-ADDRESS is the model server you were given. With it, the script goes straight
# on to the sign-in. Without it, it only installs.
# Must run on bash 3.2, the version macOS ships.
set -euo pipefail

source_repo=${GREEN_CODE_REPO:-https://github.com/voidharbor/green-code.git}
folder=${GREEN_CODE_DIR:-$HOME/green-code}
bin=$HOME/.local/bin
settings=${XDG_CONFIG_HOME:-$HOME/.config}/green-code
# green-code is written for this OpenCode. The newest one is a different program.
opencode_version=1.18.34
server=${1:-}

step() { printf '\n%s\n' "$*"; }
die() {
    printf '\n%s\n' "$@" >&2
    exit 1
}

case $server in
    '' | https://*) ;;
    *) die "The server address must start with https:// and this one does not: $server" ;;
esac

if [[ $(uname -s) == Darwin ]] && ! xcode-select -p > /dev/null 2>&1; then
    xcode-select --install > /dev/null 2>&1 || true
    die "Your Mac needs Apple's command line tools first. A window just opened for that." \
        'Click Install, wait until it is done, then paste the same line again.'
fi
command -v git > /dev/null 2>&1 || die 'This needs git. Install git and run this again.'
command -v curl > /dev/null 2>&1 || die 'This needs curl. Install curl and run this again.'

step '1 of 4  OpenCode, the program green-code runs on'
PATH=$HOME/.opencode/bin:$bin:$PATH
if command -v opencode > /dev/null 2>&1; then
    have=$(opencode --version 2> /dev/null | tail -n 1) || have=unknown
    echo "   already here: version $have"
    case $have in
        1.*) ;;
        *) echo "   green-code is written for version $opencode_version. If the screen does not start, run:"
           echo "   curl -fsSL https://opencode.ai/install | bash -s -- --version $opencode_version" ;;
    esac
else
    curl -fsSL https://opencode.ai/install | bash -s -- --version "$opencode_version"
    command -v opencode > /dev/null 2>&1 || die 'OpenCode did not install. Look at the lines above for the reason.'
fi

step '2 of 4  green-code itself'
if [[ -d $folder/.git ]]; then
    git -C "$folder" pull --ff-only --quiet
    echo "   updated in $folder"
else
    [[ ! -e $folder ]] || die "$folder exists and is not green-code. Move it away and run this again."
    git clone --quiet "$source_repo" "$folder"
    echo "   put in $folder"
fi

step '3 of 4  the green-code command'
mkdir -p "$bin"
ln -sf "$folder/green-code" "$bin/green-code"
case $(basename "${SHELL:-}") in
    zsh) startup=$HOME/.zshrc ;;
    bash) startup=$HOME/.bashrc ;;
    *) startup=$HOME/.profile ;;
esac
# shellcheck disable=SC2016
path_line='export PATH="$HOME/.local/bin:$PATH"'
if grep -q -F "$path_line" "$startup" 2> /dev/null; then
    echo '   ready'
else
    printf '\n# for green-code\n%s\n' "$path_line" >> "$startup"
    echo "   ready, and added to $startup for new terminal windows"
fi

step '4 of 4  sign in'
if [[ -z $server ]]; then
    echo '   No server address was given. When you have one: green-code login https://THE-ADDRESS'
elif [[ ${GREEN_CODE_NO_LOGIN:-0} == 1 ]] || ! (: < /dev/tty) 2> /dev/null; then
    echo "   Run this to sign in: green-code login $server"
else
    echo '   Type the username and the invite code you were given. Nothing shows while'
    echo '   you type the code. Then you choose your own password.'
    "$bin/green-code" login "$server" < /dev/tty
    if [[ -s $settings/token && -d ${CLAUDE_CONFIG_DIR:-$HOME/.claude} ]] && command -v python3 > /dev/null 2>&1; then
        step 'Claude Code is on this computer. Bringing its skills over.'
        "$bin/green-code" import || true
    fi
fi

command -v npx > /dev/null 2>&1 || {
    step 'One thing is missing for /chrome, the browser: Node.js. Get it at https://nodejs.org'
}
step 'Done. Open a NEW terminal window, go to a folder you want to work in, and type: green-code'
