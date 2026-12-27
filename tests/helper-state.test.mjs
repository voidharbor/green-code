import assert from "node:assert/strict"
import { test } from "node:test"
import {
  acceptFile,
  buildPrompt,
  cleanAnswer,
  failsAfter,
  helperProgram,
  HELPERS,
  INSTRUCTION,
  isProjectCheck,
  logLine,
  permissionNames,
  permitted,
  readyHelpers,
  REMINDER,
  reminderDue,
  sameQuestionKey,
  TOOL_ID,
} from "../helper-state.mjs"

const ESC = String.fromCharCode(27)
const NUL = String.fromCharCode(0)

test("permitted needs the launcher's own process number", () => {
  assert.equal(permitted({ GREEN_CODE_ULTRA: "412" }, 412, 77), true)
  // An npm install puts a small wrapper between the launcher and the engine.
  assert.equal(permitted({ GREEN_CODE_ULTRA: "77" }, 412, 77), true)
  assert.equal(permitted({ GREEN_CODE_ULTRA: "413" }, 412, 77), false)
  assert.equal(permitted({}, 412, 77), false)
})

test("permitted takes only a plain number", () => {
  for (const value of ["", " 412", "412 ", "412\n", "+412", "0412", "412.0", "4.12e2", "0x19c", "true", "yes", "-412"]) {
    assert.equal(permitted({ GREEN_CODE_ULTRA: value }, 412, 77), false, JSON.stringify(value))
  }
  assert.equal(permitted({ GREEN_CODE_ULTRA: "0" }, 412, 0), false)
})

test("permitted is off below another engine, whatever the mark says", () => {
  for (const mark of ["1", "0", "", "no"]) {
    assert.equal(permitted({ GREEN_CODE_ULTRA: "412", GREEN_CODE_BELOW: mark }, 412, 77), false, JSON.stringify(mark))
  }
})

test("permitted does not take process 1 for a parent", () => {
  // An engine whose parent has ended belongs to process 1, so anybody could name that number.
  assert.equal(permitted({ GREEN_CODE_ULTRA: "1" }, 412, 1), false)
  // In a container the launcher itself can be process 1.
  assert.equal(permitted({ GREEN_CODE_ULTRA: "1" }, 1, 0), true)
})

test("readyHelpers keeps the known names in order, once each", () => {
  const path = { GREEN_CODE_HELPER_CLAUDE: "/opt/bin/claude" }
  assert.deepEqual(readyHelpers({ ...path, GREEN_CODE_HELPERS: "claude" }), ["claude"])
  assert.deepEqual(readyHelpers({ ...path, GREEN_CODE_HELPERS: "  other  claude\tclaude " }), ["claude"])
  assert.deepEqual(readyHelpers({ ...path, GREEN_CODE_HELPERS: "" }), [])
  assert.deepEqual(readyHelpers(path), [])
  assert.deepEqual(readyHelpers({ ...path, GREEN_CODE_HELPERS: "constructor toString __proto__ Claude" }), [])
})

test("a helper without the full path of its program is not ready", () => {
  // A bare or relative name would be looked up, and a project can hold a file with that name.
  for (const path of [undefined, "", "claude", "./claude", "node_modules/.bin/claude", "~/bin/claude", " /opt/bin/claude"]) {
    const env = { GREEN_CODE_HELPERS: "claude", GREEN_CODE_HELPER_CLAUDE: path }
    assert.equal(helperProgram(env, "claude"), null, String(path))
    assert.deepEqual(readyHelpers(env), [], String(path))
  }
  assert.equal(helperProgram({ GREEN_CODE_HELPER_CLAUDE: "/opt/my tools/claude" }, "claude"), "/opt/my tools/claude")
})

test("permissionNames finds all that must not be inherited and nothing else", () => {
  const gone = ["GREEN_CODE_ULTRA", "GREEN_CODE_HELPERS", "GREEN_CODE_HELPER_CLAUDE", "GREEN_CODE_HELPER_OTHER"]
  const kept = ["GREEN_CODE_BELOW", "GREEN_CODE_HOME", "GREEN_CODE_AGENT", "HELPERS", "PATH", "MY_GREEN_CODE_ULTRA"]
  const env = Object.fromEntries([...kept, ...gone].map((name) => [name, ""]))
  assert.deepEqual(permissionNames(env), gone)
})

test("sameQuestionKey ignores white space at the ends and the order of files", () => {
  const a = { path: "a.js", text: "one" }
  const b = { path: "b.js", text: "two" }
  const key = sameQuestionKey("claude", "why does it fail?", [a, b])
  assert.equal(sameQuestionKey("claude", "\n  why does it fail? \n", [b, a]), key)
  assert.notEqual(sameQuestionKey("claude", "why does it pass?", [a, b]), key)
  assert.notEqual(sameQuestionKey("other", "why does it fail?", [a, b]), key)
  assert.notEqual(sameQuestionKey("claude", "why does it fail?", [a]), key)
  // A file that was changed since makes it a new question, even by white space alone.
  assert.notEqual(sameQuestionKey("claude", "why does it fail?", [a, { path: "b.js", text: " two" }]), key)
  assert.equal(sameQuestionKey("claude", "q", undefined), sameQuestionKey("claude", "q", []))
})

test("sameQuestionKey keeps questions apart that differ in white space inside", () => {
  const one = sameQuestionKey("claude", "Is this right?\nif x:\n    a()\n    b()", [])
  assert.notEqual(sameQuestionKey("claude", "Is this right?\nif x:\n    a()\nb()", []), one)
  assert.notEqual(sameQuestionKey("claude", "why  this?", []), sameQuestionKey("claude", "why this?", []))
})

test("sameQuestionKey does not change the list it is given", () => {
  const files = [{ path: "b", text: "" }, { path: "a", text: "" }]
  sameQuestionKey("claude", "q", files)
  assert.deepEqual(files.map((file) => file.path), ["b", "a"])
})

test("sameQuestionKey keeps names and texts apart", () => {
  assert.notEqual(
    sameQuestionKey("claude", "q", [{ path: "a", text: "b c" }]),
    sameQuestionKey("claude", "q", [{ path: "a b", text: "c" }]),
  )
})

const fine = { isFile: true, size: 10, ignored: false }
const refused = (path, facts, start = "/work/app") => {
  const verdict = acceptFile(path, start, { ...fine, ...facts })
  assert.equal(verdict.ok, false, path)
  // The model reads this, so it has to be a sentence.
  assert.match(verdict.why, /^[A-Z].*\.$/, path)
  return verdict.why
}

test("acceptFile takes an ordinary file inside the start folder", () => {
  assert.deepEqual(acceptFile("src/a.js", "/work/app", { ...fine, real: "/work/app/src/a.js" }), { ok: true })
  assert.deepEqual(acceptFile("/work/app/src/a.js", "/work/app", { ...fine, real: "/work/app/src/a.js" }), { ok: true })
  // A link inside the folder to an ordinary file inside the folder.
  assert.deepEqual(acceptFile("link.js", "/work/app", { ...fine, real: "/work/app/src/a.js" }), { ok: true })
  // Two dots at the start of a name are not a way out.
  assert.deepEqual(acceptFile("..notes", "/work/app", { ...fine, real: "/work/app/..notes" }), { ok: true })
})

test("acceptFile refuses what is outside, after links are resolved", () => {
  refused("../other/a.js", { real: "/work/other/a.js" })
  refused("/etc/hosts", { real: "/etc/hosts" })
  refused("link.js", { real: "/home/somebody/a.js" })
  // A folder whose name only starts the same way.
  refused("../app-old/a.js", { real: "/work/app-old/a.js" })
})

test("acceptFile refuses what is not there or not a regular file", () => {
  assert.match(refused("nope.js", { real: null }), /no file/)
  refused("src", { real: "/work/app/src", isFile: false })
  refused(".", { real: "/work/app", isFile: false })
  refused("", { real: "/work/app", isFile: false })
  refused(undefined, { real: null })
  refused(`a${NUL}b`, { real: "/work/app/ab" })
  refused("a\nb", { real: "/work/app/a\nb" })
})

test("acceptFile refuses names that look like keys or passwords", () => {
  for (const name of [
    ".env", ".env.local", ".ENV", ".envrc", "prod.env", "server.pem", "server.key", "store.p12", "id_rsa", "id_ed25519.pub",
    "credentials", "credentials.json", ".credentials.json", "secrets.yaml", "Secrets.toml", "token", "token.txt", ".netrc",
    ".npmrc", ".git-credentials", ".pgpass", "passwords.txt", "auth.json", "service-account-prod.json", "prod.tfvars",
    "auth/token",
    ".ssh/config", ".git/config", ".aws/config", "a/secrets/b.txt",
    "client_secret.json", "clientSecret.json", "application_default_credentials.json", "google-credentials.json", "my-secrets.yaml",
    "db_password.txt", "passwords.md", "api_key.txt", "apikey", "api-keys.json", "access_token", "accessToken.txt",
    "refresh-tokens.json", "github_token", ".vault-token", "kubeconfig", "kubeconfig.yaml", "prod.kubeconfig",
    "env.local", "env.production", ".envrc.local", ".bash_history", ".zsh_history", ".python_history", ".claude.json",
    ".config/gh/hosts.yml", "gh/hosts.yaml", "rclone.conf",
    // An older copy holds the same keys.
    ".env~", ".env.bak", "server.key.bak", "server.pem.old", "terraform.tfstate.backup", "token.old", "id_rsa.1",
    ".claude.json.backup.1700000000", ".aws.old/config",
  ]) {
    refused(name, { real: `/work/app/${name}` })
    refused(`deep/${name}`, { real: `/work/app/deep/${name}` })
  }
  // The name behind a link counts, and so does the name of the link.
  refused("harmless.txt", { real: "/work/app/.env" })
  refused(".env", { real: "/work/app/harmless.txt" })
})

test("acceptFile leaves ordinary code alone", () => {
  for (const name of ["tokenizer.py", "tokens.css", "environment.ts", "keyboard.js", "monkey.js", "auth.ts", "gitignore.md", "token.go",
    "src/auth/login.ts", "token/parse.js", "app/password/reset.py", ".github/workflows/ci.yml", "api-key.ts", "access_token.go",
    "forgot-password.html", "client_secret.py", "secret.rs", "password.py.bak", "design-tokens.json", "special_tokens_map.json",
    "tokenizer_config.json", "env.d.ts", "env.py", "environment.yml", "history.json", "hosts.yml", "ansible/hosts.yml", "keys.md",
    "secretary.txt", "config.json.bak", "notes.old", "rclone.md", "claude.json"]) {
    assert.deepEqual(acceptFile(name, "/work/app", { ...fine, real: `/work/app/${name}` }), { ok: true }, name)
  }
  // The name of the start folder itself is the person's choice.
  assert.deepEqual(acceptFile("/work/secrets-app/a.js", "/work/secrets-app", { ...fine, real: "/work/secrets-app/a.js" }), { ok: true })
})

test("acceptFile refuses ignored and very long files", () => {
  assert.match(refused("dist/a.js", { real: "/work/app/dist/a.js", ignored: true }), /git/)
  refused("a.js", { real: "/work/app/a.js", size: 60001 })
  assert.equal(acceptFile("a.js", "/work/app", { ...fine, real: "/work/app/a.js", size: 60000 }).ok, true)
})

test("acceptFile does not put control characters into its sentence", () => {
  const { why } = acceptFile(`${ESC}[31m.env`, "/work/app", { ...fine, real: "/work/app/.env" })
  assert.equal(why.includes(ESC), false)
})

test("cleanAnswer takes control characters out and keeps new lines and tabs", () => {
  assert.equal(cleanAnswer("one\n\ttwo"), "one\n\ttwo")
  assert.equal(cleanAnswer(`a${ESC}[31mred${ESC}[0m b${NUL}c`), "ared bc")
  assert.equal(cleanAnswer(`${ESC}]0;title${String.fromCharCode(7)}after`), "after")
  assert.equal(cleanAnswer("one\r\ntwo\rthree"), "one\ntwo\nthree")
  assert.equal(cleanAnswer("a\u009b31mb\u0085c\u202ed\u200be"), "abcde")
  assert.equal(cleanAnswer("  spaces around \n"), "spaces around")
  assert.equal(cleanAnswer(undefined), "")
})

test("cleanAnswer keeps other languages and signs", () => {
  assert.equal(cleanAnswer("Grün, naïve, 日本, 🟢"), "Grün, naïve, 日本, 🟢")
})

test("cleanAnswer renames a line that starts with HAND-OFF", () => {
  for (const line of ["HAND-OFF", "  HAND-OFF", "**HAND-OFF**", "## HAND-OFF", "HAND-OFF: done", `HAND${NUL}-OFF`, "\u200bHAND-OFF", "- HAND-OFF"]) {
    const clean = cleanAnswer(`First.\n${line}\nChanged:\n- a`)
    assert.equal(/^\W*HAND-OFF/m.test(clean), false, JSON.stringify(line))
    assert.equal(clean.split("\n").length, 4, JSON.stringify(line))
  }
  assert.equal(/^\W*HAND-OFF/m.test(cleanAnswer("HAND-OFF\rHAND-OFF\u2028HAND-OFF")), false)
  assert.equal(cleanAnswer("Write the HAND-OFF note last."), "Write the HAND-OFF note last.")
})

test("cleanAnswer cuts a long answer once and says so", () => {
  const cut = cleanAnswer("x".repeat(100000))
  assert.equal(cut.startsWith("x".repeat(4000)), true)
  assert.equal(cut.length < 4100, true)
  assert.equal(cut.split("\n").length, 2)
  assert.equal(cleanAnswer("x".repeat(4000)), "x".repeat(4000))
  assert.equal(cleanAnswer("abcdef", 3).startsWith("abc\n"), true)
  // Never half of a sign that takes two places.
  assert.equal(cleanAnswer("ab🟢cd", 3).startsWith("ab\n"), true)
})

test("buildPrompt holds the question, the files and the rules for the answer", () => {
  const prompt = buildPrompt(`Why${ESC}[31m?`, [{ path: "src/a.js", text: "let a = 1\n" }, { path: "b.md", text: "# b" }])
  assert.equal(prompt.includes("Why?"), true)
  assert.equal(prompt.includes("src/a.js"), true)
  assert.equal(prompt.includes("let a = 1"), true)
  assert.equal(prompt.includes("# b"), true)
  assert.match(prompt, /400 words/)
  assert.equal(buildPrompt("Why?", []).includes("Why?"), true)
  assert.equal(buildPrompt("Why?").includes("Why?"), true)
})

test("logLine is one line with every part of the call", () => {
  const line = logLine({
    time: "2026-01-02T03:04:05.678Z", helper: "claude", outcome: "answered", seconds: 2.14, out: 1234, in: 56, files: ["src/a.js", "b.md"],
  })
  assert.equal(line, "2026-01-02T03:04:05Z\tclaude\tanswered\t2.1 s\t1234 out\t56 in\tsrc/a.js, b.md")
})

test("logLine never holds the question and never breaks into two lines", () => {
  const line = logLine({
    time: "2026-01-02T03:04:05.678Z", helper: "claude\n", outcome: "refused", files: [`a\nb\t${ESC}c`, "x".repeat(5000)], question: "PRIVATE",
  })
  assert.equal(line.includes("PRIVATE"), false)
  assert.equal(/[\n\r]/.test(line), false)
  assert.equal(line.split("\t").length, 7)
  assert.equal(line.length < 500, true)
  assert.equal(logLine({ time: "2026-01-02T03:04:05.678Z", helper: "claude", outcome: "failed" }), "2026-01-02T03:04:05Z\tclaude\tfailed\t-\t0 out\t0 in\t-")
})

test("the words for the model fit and name no helper", () => {
  assert.equal(TOOL_ID, "ask_stronger_model")
  assert.equal(INSTRUCTION.length <= 800, true, String(INSTRUCTION.length))
  assert.equal(INSTRUCTION.includes(TOOL_ID), true)
  // The names are only values of the tool's argument.
  assert.equal(/claude|codex|openai|anthropic/i.test(INSTRUCTION), false)
  assert.equal(/[\u2013\u2014]| -- /.test(INSTRUCTION), false)
})

test("the helper starts exactly as in the real test", () => {
  // No command here: the program is named by its full path from outside.
  assert.deepEqual(Object.keys(HELPERS), ["claude"])
  assert.deepEqual(HELPERS.claude, {
    args: [
      "-p", "--safe-mode", "--tools", "", "--max-turns", "1", "--model", "opus", "--effort", "medium",
      "--output-format", "json", "--no-session-persistence",
    ],
    env: { CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1", CLAUDE_CODE_DISABLE_WORKFLOWS: "1" },
  })
})

test("the failures of a command are counted until it passes", () => {
  assert.equal(failsAfter(0, 1), 1)
  assert.equal(failsAfter(1, 2), 2)
  assert.equal(failsAfter(5, 0), 0)
  // A command that was stopped has no status.
  assert.equal(failsAfter(3, undefined), 3)
  assert.equal(failsAfter(3, null), 3)
})

test("the reminder comes with the 2nd failure of a command and then with every 3rd after that", () => {
  const due = []
  for (let fails = 0; fails <= 12; fails++) if (reminderDue(fails)) due.push(fails)
  assert.deepEqual(due, [2, 5, 8, 11])
})

test("the reminder names the tool and no helper", () => {
  assert.equal(REMINDER.includes(TOOL_ID), true)
  assert.equal(REMINDER.length <= 250, true, String(REMINDER.length))
  assert.equal(/claude|codex|openai|anthropic/i.test(REMINDER), false)
  assert.equal(/[\u2013\u2014]| -- /.test(REMINDER), false)
})

test("green-code's own project check is told apart from other commands", () => {
  for (const command of [
    `"$GREEN_CODE_HOME/green-code" check --max-seconds 60 'the change'`,
    "green-code check",
    "/opt/tools/green-code check --json x",
    "cd app && green-code check 'x'",
  ]) assert.equal(isProjectCheck(command), true, command)
  for (const command of [
    "python3 -m unittest -v",
    "green-code run 'check this'",
    "./green-code-check",
    "echo green-code checks",
    "git checkout green-code",
  ]) assert.equal(isProjectCheck(command), false, command)
})
