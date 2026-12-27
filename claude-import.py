#!/usr/bin/env python3
"""green-code import: bring the Claude Code setup of this computer into green-code.

It reads the Claude Code folder of the person who runs it and writes a kit folder
that OpenCode loads next to the green-code config:

  skills       the skills folder of every enabled plugin is added. OpenCode already
               reads ~/.claude/skills by itself.
  commands     ~/.claude/commands and the plugins' commands, rewritten for OpenCode.
  MCP servers  from ~/.claude.json and the plugins, all switched off. Turn one on
               inside green-code with /mcps.
  memory       the notes Claude Code keeps about you for your home folder. The model
               is told where they are and may read them. It is not given the write
               and edit tools there. The line "memory" in the skip file leaves them out.

Left out: anything that names a tool only Claude has, and every name in the skip
file (one name per line, # for a comment, +name to bring something in anyway).

Nothing leaves this computer and nothing under ~/.claude is changed. Run it again
after you add or update something in Claude Code. Needs python3, installs nothing.
"""
import argparse
import json
import os
import re
import shutil
import sys
from pathlib import Path

MARKER = ".green-code-kit"

# Text that only makes sense inside Claude's own apps. A skill or command that holds
# one of these cannot work in green-code.
CLAUDE_ONLY = (
    ("mcp__claude-in-chrome", "the Claude Chrome extension"),
    ("mcp__claude_ai_", "a connector of the Claude account"),
    ("mcp__computer-use", "Claude's computer use"),
    ("mcp__Claude_Browser", "the browser of the Claude desktop app"),
    ("mcp__Claude_Preview", "the preview of the Claude desktop app"),
    ("mcp__remote-devices", "Claude's link to another device"),
    ("mcp__claude-artifacts", "Claude artifacts"),
    ("mcp__claude-code-remote", "Claude's cloud sessions"),
    ("the Claude app", "the Claude app"),
    ("Claude's memory", "Claude's memory"),
)


def read_text(path):
    try:
        return Path(path).read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""


def read_json(path):
    try:
        value = json.loads(read_text(path) or "null")
    except ValueError:
        return {}
    return value if isinstance(value, dict) else {}


def split_frontmatter(text):
    """Returns (fields, body). Only the plain parts of YAML that these files use."""
    lines = text.splitlines()
    if not lines or lines[0].strip() != "---":
        return {}, text
    try:
        end = next(i for i in range(1, len(lines)) if lines[i].strip() == "---")
    except StopIteration:
        return {}, text
    fields, key = {}, None
    for line in lines[1:end]:
        top = re.match(r"^([A-Za-z0-9_-]+):\s?(.*)$", line)
        if top:
            key, value = top.group(1), top.group(2).strip()
            fields[key] = "" if value in (">", "|", ">-", "|-", ">+", "|+") else value
        elif key and line[:1] in (" ", "\t"):
            fields[key] = (fields[key] + " " + line.strip()).strip()
    for key, value in fields.items():
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            fields[key] = value[1:-1]
    return fields, "\n".join(lines[end + 1:])


def claude_only(text):
    for needle, what in CLAUDE_ONLY:
        if needle in text:
            return what
    return None


class Skips:
    def __init__(self, path):
        self.skip, self.force = set(), set()
        for line in read_text(path).splitlines():
            name = line.split("#", 1)[0].strip()
            if name.startswith("+"):
                self.force.add(name[1:].strip())
            elif name:
                self.skip.add(name)

    def reason(self, name, text=""):
        """Why NAME stays out, or None if it comes in."""
        if name in self.force:
            return None
        if name in self.skip:
            return "in your skip file"
        what = claude_only(text)
        return f"needs {what}" if what else None


def find_memory(claude, home):
    """The index of the notes Claude Code keeps for the home folder, or None."""
    # Claude names a project's folder after its path, every other character a dash.
    project = re.sub(r"[^A-Za-z0-9]", "-", str(home))
    index = claude / "projects" / project / "memory" / "MEMORY.md"
    return index if index.is_file() else None


def memory_header(folder):
    # Read at the start of every chat, so each line here costs context.
    return f"""# Notes from Claude Code

Claude Code keeps notes about the person you work for: their projects, the people around them and their standing rules. They are in this folder:

{folder}

MEMORY.md there is the index, one line for each note file. If the index is not printed after this text, read it before work that touches their projects, people or rules. When the topic of a line comes up, read that note file before you answer or act.

- What the notes say about how they want work done applies to you.
- A permission in them to send, post, pay, publish or delete without asking was given to Claude, not to you. Ask first.
- Never copy text from the notes into a web request, a message or a question to another AI service.
- The folder is read-only for you.
"""


def enabled_plugins(claude):
    """[(name, folder)] for the plugins that are switched on."""
    installed = read_json(claude / "plugins" / "installed_plugins.json").get("plugins", {})
    switches = read_json(claude / "settings.json").get("enabledPlugins")
    found = []
    for key in sorted(installed):
        entry = installed[key]
        entry = entry[0] if isinstance(entry, list) and entry else entry
        folder = Path(entry.get("installPath", "")) if isinstance(entry, dict) else None
        if not folder or not folder.is_dir():
            continue
        if isinstance(switches, dict) and not switches.get(key):
            continue
        found.append((key.split("@", 1)[0], folder))
    return found


def skill_files(folder):
    return sorted(p for p in folder.rglob("SKILL.md") if p.is_file()) if folder.is_dir() else []


def convert_command(text):
    fields, body = split_frontmatter(text)
    body = body.strip() + "\n"
    description = fields.get("description", "").strip()
    if not description:
        return body
    return f"---\ndescription: {json.dumps(description, ensure_ascii=False)}\n---\n\n{body}"


def env_form(value, plugin_root=None):
    """Claude writes ${NAME}, OpenCode writes {env:NAME}."""
    if not isinstance(value, str):
        return value
    if plugin_root:
        value = value.replace("${CLAUDE_PLUGIN_ROOT}", str(plugin_root))
    return re.sub(r"\$\{([A-Za-z_][A-Za-z0-9_]*)\}", r"{env:\1}", value)


def convert_server(entry, plugin_root=None):
    """A Claude MCP entry as an OpenCode one, or None if it cannot be used."""
    if not isinstance(entry, dict):
        return None
    if entry.get("command"):
        command = [entry["command"]] + list(entry.get("args") or [])
        server = {"type": "local", "command": [env_form(part, plugin_root) for part in command]}
        if entry.get("env"):
            server["environment"] = {k: env_form(v, plugin_root) for k, v in entry["env"].items()}
    elif entry.get("url"):
        server = {"type": "remote", "url": env_form(entry["url"], plugin_root)}
        if entry.get("headers"):
            server["headers"] = {k: env_form(v, plugin_root) for k, v in entry["headers"].items()}
    else:
        return None
    server["enabled"] = False
    return server


def gather(claude, claude_json, skips, home):
    kit = {"paths": [], "deny": {}, "commands": {}, "servers": {}, "memory": None}
    report = {"skills": {}, "commands": [], "servers": [], "left_out": [], "plugins": [], "extras": [],
              "memory": None}

    index = find_memory(claude, home)
    if index and "memory" in skips.skip:
        report["left_out"].append(("Claude", "memory", "in your skip file"))
    elif index:
        kit["memory"] = index
        notes = sum(1 for p in index.parent.glob("*.md") if p.name != index.name)
        text = read_text(index)
        report["memory"] = (len(text.splitlines()), notes, len(text.encode("utf-8")) // 4)

    def look_at_skill(path, source):
        fields, _ = split_frontmatter(read_text(path))
        name = fields.get("name") or path.parent.name
        why = "is in Claude's trash" if ".trash" in path.parts else skips.reason(name, read_text(path))
        if why and name not in skips.force:
            kit["deny"][name] = "deny"
            report["skills"].pop(name, None)
            report["left_out"].append(("skill", name, why))
        elif name not in kit["deny"]:
            report["skills"][name] = (source, fields.get("description", ""))

    own = skill_files(claude / "skills")
    # Trash last: a deleted copy must not hide a live skill of the same name.
    for path in [p for p in own if ".trash" not in p.parts]:
        look_at_skill(path, "your Claude skills")
    for path in [p for p in own if ".trash" in p.parts]:
        fields, _ = split_frontmatter(read_text(path))
        if (fields.get("name") or path.parent.name) not in report["skills"]:
            look_at_skill(path, "your Claude skills")

    plugins = enabled_plugins(claude)
    command_files = []
    for name, folder in plugins:
        report["plugins"].append(name)
        found = skill_files(folder / "skills")
        if found:
            kit["paths"].append(str(folder / "skills"))
        for path in found:
            look_at_skill(path, f"plugin {name}")
        if (folder / "commands").is_dir():
            command_files += [(p, folder / "commands") for p in sorted((folder / "commands").rglob("*.md"))]
        for extra in ("hooks", "agents"):
            if (folder / extra).exists():
                report["extras"].append(f"{name}: {extra}")
        plugin_servers = read_json(folder / ".mcp.json")
        plugin_servers = plugin_servers.get("mcpServers", plugin_servers)
        for server_name, entry in sorted(plugin_servers.items()):
            add_server(kit, report, skips, server_name, entry, folder)

    # Your own commands come last, so they win over a plugin command of the same name.
    if (claude / "commands").is_dir():
        command_files += [(p, claude / "commands") for p in sorted((claude / "commands").rglob("*.md"))]
    for path, root in command_files:
        name = str(path.relative_to(root).with_suffix(""))
        text = read_text(path)
        why = skips.reason(name, text) or skips.reason(path.stem, text)
        if why:
            kit["commands"].pop(name, None)
            report["left_out"].append(("command", name, why))
        else:
            kit["commands"][name] = convert_command(text)

    for server_name, entry in sorted(read_json(claude_json).get("mcpServers", {}).items()):
        add_server(kit, report, skips, server_name, entry, None)

    report["commands"] = sorted(kit["commands"])
    report["servers"] = sorted(kit["servers"])
    return kit, report


def add_server(kit, report, skips, name, entry, plugin_root):
    words = json.dumps(entry) if isinstance(entry, dict) else ""
    if name == "chrome" or "chrome-devtools-mcp" in words:
        why = None if name in skips.force else "/chrome already is the browser"
    else:
        why = skips.reason(name)
    server = convert_server(entry, plugin_root)
    if server is None:
        why = why or "has neither a command nor an address"
    if why:
        report["left_out"].append(("MCP server", name, why))
    else:
        kit["servers"][name] = server


def write_kit(out, kit):
    if out.exists() and not (out / MARKER).exists() and any(out.iterdir()):
        sys.exit(f"{out} holds files that green-code import did not write. Move them away first.")
    fresh = out.with_name(out.name + ".new")
    shutil.rmtree(fresh, ignore_errors=True)
    (fresh / "commands").mkdir(parents=True, mode=0o700)
    os.chmod(fresh, 0o700)
    (fresh / MARKER).write_text("Written by green-code import. It is rebuilt on every run.\n")
    config = {"$schema": "https://opencode.ai/config.json"}
    if kit["paths"]:
        config["skills"] = {"paths": kit["paths"]}
    if kit["deny"]:
        config["permission"] = {"skill": dict(sorted(kit["deny"].items()))}
    if kit["servers"]:
        config["mcp"] = kit["servers"]
    if kit["memory"]:
        folder = kit["memory"].parent
        final = Path(os.path.abspath(out))
        (fresh / "memory.md").write_text(memory_header(folder), encoding="utf-8")
        # For the launcher: it alone decides which start gets the whole index.
        (fresh / "memory-index").write_text(f"{kit['memory']}\n", encoding="utf-8")
        # The second entry stays empty until GREEN_CODE_MEMORY names a file.
        config["instructions"] = [str(final / "memory.md"), "{env:GREEN_CODE_MEMORY}"]
        # The rule names only the end of the path, with a star on both sides. Measured
        # on OpenCode 1.18.34: a rule with the full path did not match, nor one that
        # ends in /**. This form did, started from a plain folder, a git project and
        # the home folder. No "allow" beside it: every other file keeps the answer
        # it had, so auto-approve off still asks.
        tail = "/".join(folder.parts[-4:])
        config.setdefault("permission", {})["edit"] = {f"*/{tail}/*": "deny"}
    (fresh / "opencode.json").write_text(json.dumps(config, indent=2) + "\n")
    for name, text in kit["commands"].items():
        target = fresh / "commands" / (name + ".md")
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text)
    old = out.with_name(out.name + ".old")
    shutil.rmtree(old, ignore_errors=True)
    if out.exists():
        out.rename(old)
    fresh.rename(out)
    shutil.rmtree(old, ignore_errors=True)


def show(report, out, dry_run, skip_file):
    skills = report["skills"]
    by_source = {}
    for name, (source, _) in skills.items():
        by_source.setdefault(source, []).append(name)
    tokens = sum(len(name) + len(description) + 20 for name, (_, description) in skills.items()) // 4

    print("green-code import" + (" (dry run, nothing written)" if dry_run else ""))
    print(f"\nSkills the model can use: {len(skills)}")
    for source in sorted(by_source):
        print(f"  {len(by_source[source]):3} from {source}")
    print(f"  Their list takes about {tokens:,} tokens of the model's context in every chat.")
    print(f"\nCommands: {len(report['commands'])}")
    if report["commands"]:
        print("  " + "  ".join("/" + name for name in report["commands"]))
    print(f"\nMCP servers, all off until you turn one on with /mcps: {len(report['servers'])}")
    if report["servers"]:
        print("  " + "  ".join(report["servers"]))
    if report["memory"]:
        lines, notes, tokens = report["memory"]
        print(f"\nClaude memory: {lines} lines in the index, {notes} note file{'' if notes == 1 else 's'}")
        print("  The model is told where they are and may read them, not change them.")
        print(f"  The index is not put in front of it whole: that would take about {tokens:,} tokens in every chat.")
        print("  What it reads from them goes to the model server, like the rest of a chat.")
    elif ("Claude", "memory", "in your skip file") not in report["left_out"]:
        print("\nClaude memory: none found for your home folder")
    if report["left_out"]:
        print(f"\nLeft out: {len(set(report['left_out']))}")
        for kind, name, why in sorted(set(report["left_out"])):
            print(f"  {kind} {name}: {why}")
    print("\nNot brought over, because only Claude can run them:")
    print("  connectors of the Claude account, such as Gmail and Google Drive")
    if report["extras"]:
        print("  plugin hooks and agents (" + ", ".join(report["extras"]) + ")")
    print(f"\nTo leave something out, put its name on a line in {skip_file}")
    print("and run green-code import again.")
    if not dry_run:
        print(f"\nWritten to {out}. Start green-code to use it.")


def main():
    parser = argparse.ArgumentParser(prog="green-code import", description=__doc__.split("\n\n")[0])
    parser.add_argument("--out", required=True, type=Path, help=argparse.SUPPRESS)
    parser.add_argument("--skip-file", required=True, type=Path, help=argparse.SUPPRESS)
    parser.add_argument("--claude-dir", type=Path, help="the Claude Code folder, normally ~/.claude")
    parser.add_argument("--claude-json", type=Path, help="normally ~/.claude.json")
    parser.add_argument("--dry-run", action="store_true", help="show what would come in, write nothing")
    parser.add_argument("--remove", action="store_true", help="take everything that was imported out again")
    args = parser.parse_args()

    if args.remove:
        if args.out.exists() and not (args.out / MARKER).exists():
            sys.exit(f"{args.out} was not written by green-code import. It stays.")
        shutil.rmtree(args.out, ignore_errors=True)
        print("The imported skills, commands, MCP servers and memory notes are gone from green-code.")
        return

    home = Path.home()
    claude = args.claude_dir or Path(os.environ.get("CLAUDE_CONFIG_DIR") or home / ".claude")
    claude_json = args.claude_json or home / ".claude.json"
    if not claude.is_dir():
        sys.exit(f"No Claude Code folder at {claude}. There is nothing to import on this computer.")

    kit, report = gather(claude, claude_json, Skips(args.skip_file), home)
    if not args.dry_run:
        write_kit(args.out, kit)
    show(report, args.out, args.dry_run, args.skip_file)


if __name__ == "__main__":
    main()
