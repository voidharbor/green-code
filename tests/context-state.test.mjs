import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"

// Give the plugins a private settings folder before they look up its path.
const root = mkdtempSync(join(tmpdir(), "green-context-"))
after(() => rmSync(root, { recursive: true, force: true }))
process.env.XDG_CONFIG_HOME = root
// Inside a running green-code this names the real config, which is none of this test's business.
delete process.env.OPENCODE_CONFIG
const { settingsFolder } = await import("../config-state.mjs")
assert.equal(settingsFolder, join(root, "green-code"))
const { contextChoices, contextSummary, defaultModel } = await import("../context-state.mjs")

const model = (id, context, serverID) => ({
  id, name: id, limit: { context }, api: serverID ? { id: serverID } : undefined,
})
const state = (...entries) => ({
  config: { model: "local/NAME" },
  provider: [
    { id: "other", models: { "NAME-32k": model("NAME-32k", 32768) } },
    { id: "local", models: Object.fromEntries(entries.map((entry) => [entry.id, entry])) },
  ],
})
const normal = model("NAME", 131072, "NAME")
const limit = model("NAME-64k", 65536, "NAME")
const copy = model("NAME-256k", 262144, "NAME-256k")
const all = state(copy, normal, limit)

const defaultRow = {
  value: "default",
  title: "131,072 tokens (default)",
  description: "The window green-code uses unless you pick another. No reload.",
}
const limitRow = {
  value: "64k",
  title: "65,536 tokens",
  description: "Same model, tidied up sooner. Turns stay quick. No reload.",
}
const copyRow = {
  value: "256k",
  title: "262,144 tokens",
  description: "More room, slower answers. Reloads the model on every switch.",
}
const checkRow = {
  value: "project-check",
  title: "Project check (friendlyfire): on",
  description: "Whole-project check after edits. Adds 20 s or more.",
}

test("a single window still has a default row and the check", () => {
  const choices = contextChoices(state(model("NAME", 65536)), "", "")
  assert.equal(choices.current, "default")
  assert.deepEqual(choices.options, [{ ...defaultRow, title: "65,536 tokens (default)" }, checkRow])
})

test("only exact window names of the configured model and provider are listed", () => {
  const similar = ["NAMEx-64k", "NAME-64kb", "NAME-k", "NAME-1K", "NAME-12345k", "other"]
  const choices = contextChoices(state(normal, limit, ...similar.map((name) => model(name, 123))), "64k", "off\non")
  assert.equal(choices.current, "64k")
  assert.deepEqual(choices.options, [limitRow, defaultRow, { ...checkRow, title: "Project check (friendlyfire): off" }])
})

test("the window rows are sorted by tokens, then the check", () => {
  const choices = contextChoices(all, "256k\n64k", "yes")
  assert.equal(choices.current, "256k")
  assert.deepEqual(choices.options, [limitRow, defaultRow, copyRow, checkRow])
})

test("the name requested from the server takes precedence over size", () => {
  const smallCopy = model("NAME-64k", 65536, "NAME-64k")
  const choices = contextChoices(state(normal, smallCopy), "", "on")
  assert.equal(choices.options[0].description, copyRow.description)
})

test("without a server name, smaller means a limit and larger means a copy", () => {
  const models = state(model("NAME-256k", 262144), normal, model("NAME-64k", 65536))
  assert.deepEqual(contextChoices(models, "", "on").options, [limitRow, defaultRow, copyRow, checkRow])
})

test("an unavailable or malformed choice selects the default", () => {
  for (const value of ["32k", "default", "64K", "64k ", "64", "bad\n64k", "project-check", ""]) {
    assert.equal(contextChoices(all, value, "on").current, "default", value)
  }
})

test("control characters in model names and window sizes stay off the terminal", () => {
  const name = "a.b" + String.fromCodePoint(27, 0x202e)
  const models = state(model(name, "131" + String.fromCodePoint(7) + "072"), model(name + "-64k", 65536))
  models.config.model = "local/" + name
  const choices = contextChoices(models, "64k", "on")
  assert.deepEqual(choices.options, [limitRow, defaultRow, checkRow])
})

test("a failed save leaves the destination alone and a retry can succeed", () => {
  const file = join(settingsFolder, "context")
  mkdirSync(file, { recursive: true })
  const choices = contextChoices(all, "", "")
  assert.throws(() => choices.pick("64k"))
  assert.ok(statSync(file).isDirectory())
  rmdirSync(file)
  choices.pick("256k")
  assert.equal(contextSummary(), "262,144 tokens")
  choices.pick("default")
})

test("a pick saves only the next start's choice and /config reads the saved window", () => {
  const context = join(settingsFolder, "context")
  const check = join(settingsFolder, "project-check")
  assert.equal(contextSummary(), "default")
  const choices = contextChoices(all)
  assert.equal(choices.pick("64k"), "Context: 65,536 tokens from the next start. This chat keeps its window.")
  assert.equal(choices.current, "default")
  assert.equal(readFileSync(context, "utf8"), "64k\n")
  assert.equal(statSync(settingsFolder).mode & 0o777, 0o700)
  assert.equal(statSync(context).mode & 0o777, 0o600)
  assert.equal(contextSummary(), "65,536 tokens")
  assert.equal(existsSync(check), false)
  const reopen = () => contextChoices(all)
  assert.equal(reopen().current, "64k")
  assert.equal(reopen().pick("project-check"), "Project check: off from the next start.")
  assert.equal(readFileSync(check, "utf8"), "off\n")
  assert.equal(statSync(check).mode & 0o777, 0o600)
  assert.equal(reopen().options.at(-1).title, "Project check (friendlyfire): off")
  assert.equal(reopen().pick("project-check"), "Project check: on from the next start.")
  assert.equal(readFileSync(check, "utf8"), "on\n")
  assert.equal(reopen().current, "64k")
  assert.equal(reopen().pick("default"), "Context: 131,072 tokens from the next start. This chat keeps its window.")
  assert.equal(existsSync(context), false)
  assert.equal(contextSummary(), "default")
  writeFileSync(context, "256k\n64k")
  assert.equal(contextSummary(), "262,144 tokens")
  writeFileSync(context, "bad\n64k")
  assert.equal(contextSummary(), "default")
})

test("a larger window on the same server model reloads nothing", () => {
  const more = model("NAME-256k", 262144, "NAME")
  const choices = contextChoices(state(more, normal, limit), "256k", "")
  assert.equal(choices.current, "256k")
  assert.deepEqual(choices.options.map((option) => option.description).slice(0, 3), [
    limitRow.description,
    defaultRow.description,
    "Same model, more room. A full window reads slower. No reload.",
  ])
})

test("the list stays whole when a picked window is the engine's model", () => {
  const more = model("NAME-256k", 262144, "NAME")
  const picked = { ...state(more, normal, limit), config: { model: "local/NAME-64k" } }
  const titles = (choices) => choices.options.map((option) => option.title).slice(0, 3)
  const whole = ["65,536 tokens", "131,072 tokens (default)", "262,144 tokens"]
  // Without the launcher's file, the pick's own name leads back to the model.
  delete process.env.OPENCODE_CONFIG
  assert.equal(defaultModel(picked.config, picked.provider), "local/NAME")
  assert.deepEqual(titles(contextChoices(picked, "64k", "")), whole)
  assert.equal(contextChoices(picked, "64k", "").current, "64k")
  // With it, the file decides, whatever the engine was told.
  const file = join(root, "saved.json")
  writeFileSync(file, JSON.stringify({ model: "local/NAME" }))
  assert.equal(defaultModel({ model: "local/other" }, picked.provider, file), "local/NAME")
  process.env.OPENCODE_CONFIG = file
  assert.deepEqual(titles(contextChoices(picked, "256k", "")), whole)
  delete process.env.OPENCODE_CONFIG
  // A model whose own name ends like a window is not cut short when no shorter model exists.
  const odd = state(model("NAME-64k", 65536))
  odd.config.model = "local/NAME-64k"
  assert.equal(defaultModel(odd.config, odd.provider), "local/NAME-64k")
  // A file that is not JSON, or names nothing, is passed over.
  writeFileSync(file, "not json")
  assert.equal(defaultModel(picked.config, picked.provider, file), "local/NAME")
})
