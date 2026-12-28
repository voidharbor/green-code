import assert from "node:assert/strict"
import { test } from "node:test"
import plugin from "../local-sampling.mjs"

const hooks = await plugin.server()
const params = hooks["chat.params"]
const system = hooks["experimental.chat.system.transform"]

const kit = "/home/somebody/.config/green-code/kit"
const notes = `Instructions from: ${kit}/memory.md\n# Notes from Claude Code\n\nThe notes are in this folder:\n\n/home/somebody/notes\n`
const rules = "Instructions from: /opt/green-code/rules.md\n# green-code rules\n\nYour name is green-code.\n"
const start = "You are a coding agent.\n<env>\n  Platform: linux\n</env>\n"

async function sent(providerID, text, env = { OPENCODE_CONFIG_DIR: kit }) {
  const before = { ...process.env }
  Object.assign(process.env, env)
  const list = [text]
  const output = { system: list }
  try {
    await system({ sessionID: "s", model: { providerID } }, output)
  } finally {
    for (const name of Object.keys(env)) {
      if (name in before) process.env[name] = before[name]
      else delete process.env[name]
    }
  }
  // The engine goes on with the list it handed over, so that is what counts.
  assert.equal(output.system, list)
  return list[0]
}

test("our own models get the sampling settings, others are left alone", async () => {
  for (const providerID of ["ollama", "deepthought"]) {
    const set = {}
    await params({ model: { providerID } }, set)
    assert.deepEqual(set, { temperature: 0.7, topP: 0.8 })
  }
  const other = { temperature: 1 }
  await params({ model: { providerID: "venice" } }, other)
  assert.deepEqual(other, { temperature: 1 })
})

test("our own models are told about the notes, byte for byte as the engine wrote it", async () => {
  const text = start + notes + rules
  assert.equal(await sent("ollama", text), text)
  assert.equal(await sent("deepthought", text), text)
})

test("a model that is not ours is not told about the notes, and keeps the rest", async () => {
  assert.equal(await sent("venice", start + notes + rules), start + rules)
  assert.equal(await sent("venice", start + rules + notes), start + rules)
  assert.equal(await sent("venice", start + rules), start + rules)
  assert.equal(await sent("venice", start), start)
  assert.equal(await sent("openrouter", start + notes + rules), start + rules)
})

test("the index is taken out too when green-code names one", async () => {
  const index = "Instructions from: /home/somebody/notes/MEMORY.md\n- a line about a person\n"
  const env = { OPENCODE_CONFIG_DIR: kit, GREEN_CODE_MEMORY: "/home/somebody/notes/MEMORY.md" }
  assert.equal(await sent("venice", start + notes + index + rules, env), start + rules)
  // Without the name it is a file like any other, and green-code never loads it then.
  assert.equal(await sent("venice", start + index + rules), start + index + rules)
})

test("the notes go out when the folder is written another way, or is not named at all", async () => {
  assert.equal(await sent("venice", start + notes + rules, { OPENCODE_CONFIG_DIR: `${kit}/../kit/` }), start + rules)
  const before = process.env.OPENCODE_CONFIG_DIR
  delete process.env.OPENCODE_CONFIG_DIR
  try {
    assert.equal(await sent("venice", start + notes + rules, {}), start + rules)
  } finally {
    if (before !== undefined) process.env.OPENCODE_CONFIG_DIR = before
  }
})

test("when the engine names no model the notes stay here", async () => {
  const list = [start + notes + rules]
  await system({}, { system: list })
  assert.equal(list[0], start + rules)
  const none = [start + notes]
  await system({ sessionID: "s", model: undefined }, { system: none })
  assert.equal(none[0], start)
  const unnamed = [start + notes + rules]
  await system({ model: {} }, { system: unnamed })
  assert.equal(unnamed[0], start + rules)
})

test("the notes go out even when the line with the path is written another way", async () => {
  const odd = "From the file kit/memory.md:\n# Notes from Claude Code\n\nThe notes are in this folder:\n\n/home/somebody/notes\n"
  assert.equal(await sent("venice", start + odd + rules), start + "From the file kit/memory.md:\n" + rules)
  assert.equal(await sent("venice", start + rules + odd), start + rules + "From the file kit/memory.md:\n")
  assert.equal(await sent("ollama", start + odd + rules), start + odd + rules)
})

test("an odd system text is left alone", async () => {
  const output = { system: "not a list" }
  await system({ model: { providerID: "venice" } }, output)
  assert.equal(output.system, "not a list")
  const mixed = [7, start + notes + rules]
  await system({ model: { providerID: "venice" } }, { system: mixed })
  assert.deepEqual(mixed, [7, start + rules])
})
