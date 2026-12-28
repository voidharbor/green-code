import assert from "node:assert/strict"
import { copyFileSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import plugin from "../local-sampling.mjs"
import { limits, lines } from "../loop-guard.mjs"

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

// The guard against a model that runs in a circle. What it counts is in loop-guard.test.mjs, and
// what the real engine makes of it in guard-engine.py. Here: that the plugin acts on the count.

// The engine's client, as far as the guard uses it. It only keeps what it was asked for.
function engine() {
  const asked = []
  const answer = (what) => async (request) => {
    asked.push([what, request])
    return { data: true }
  }
  return { asked, session: { abort: answer("abort"), prompt: answer("prompt") } }
}

// One command of the model in a chat: asked for, run, and what the model then reads.
async function command(guarded, n, text = "make test", result = "2 failed\n", chat = "ses_1") {
  const input = { tool: "bash", sessionID: chat, callID: `call_${n}` }
  await guarded["tool.execute.before"](input, { args: { command: text } })
  const output = { title: "", output: result, metadata: {} }
  await guarded["tool.execute.after"]({ ...input, args: { command: text } }, output)
  return output.output
}

const stopped = (chat, line) => [
  ["abort", { path: { id: chat } }],
  ["prompt", { path: { id: chat }, body: { noReply: true, parts: [{ type: "text", text: line }] } }],
]

test("the guard: a note goes under the third same result, and the fourth is not run", async () => {
  const client = engine()
  const guarded = await plugin.server({ client })
  assert.equal(await command(guarded, 1), "2 failed\n")
  assert.equal(await command(guarded, 2), "2 failed\n")
  const third = await command(guarded, 3)
  assert.match(third, /^2 failed\n\ngreen-code: this is the third time in a row/)
  await assert.rejects(command(guarded, 4), /^Error: green-code did not run this command/)
  assert.deepEqual(client.asked, [])
})

test("the guard: the tenth stops the model once, and writes the reason into the chat", async () => {
  const client = engine()
  const guarded = await plugin.server({ client })
  for (let n = 1; n <= 3; n++) await command(guarded, n)
  for (let n = 4; n < limits.sameResult.end; n++) await assert.rejects(command(guarded, n), /did not run this command/)
  assert.deepEqual(client.asked, [])
  await assert.rejects(command(guarded, limits.sameResult.end), new Error(lines.sameResult))
  assert.deepEqual(client.asked, stopped("ses_1", lines.sameResult))
  await assert.rejects(command(guarded, limits.sameResult.end + 1), new Error(lines.sameResult))
  assert.equal(client.asked.length, 2)
})

test("the guard: a new request starts the count again, and every chat has its own", async () => {
  const guarded = await plugin.server({ client: engine() })
  await command(guarded, 1)
  await command(guarded, 2)
  assert.equal(await command(guarded, 3, "make test", "2 failed\n", "ses_2"), "2 failed\n")
  await guarded.event({ event: { type: "session.idle", properties: { sessionID: "ses_1" } } })
  assert.equal(await command(guarded, 4), "2 failed\n")
  assert.equal(await command(guarded, 5), "2 failed\n")
  assert.notEqual(await command(guarded, 6), "2 failed\n")
})

test("the guard: a result that is no text is left as it is", async () => {
  const guarded = await plugin.server({ client: engine() })
  const input = { tool: "odd", sessionID: "ses_1", callID: "call_1" }
  for (let n = 1; n <= 3; n++) {
    await guarded["tool.execute.before"]({ ...input, callID: `call_${n}` }, { args: {} })
    const output = { title: "", output: undefined, metadata: {} }
    await guarded["tool.execute.after"]({ ...input, callID: `call_${n}`, args: {} }, output)
    assert.equal(output.output, undefined)
  }
})

test("the guard: a step is an answer of the model, and from the limit no command runs", async () => {
  const client = engine()
  const guarded = await plugin.server({ client })
  const answer = (n, chat = "ses_1") =>
    guarded.event({ event: { type: "message.updated", properties: { info: { id: `msg_${n}`, sessionID: chat, role: "assistant" } } } })
  for (let n = 1; n < limits.steps.most; n++) await answer(n)
  await guarded.event({ event: { type: "message.updated", properties: { info: { id: "msg_0", sessionID: "ses_1", role: "user" } } } })
  await answer(1, "ses_2")
  // The first result since step 120 carries the note of the steps, and a user's message is no step.
  assert.match(await command(guarded, 1, "echo 1", "1\n"), /^1\n\ngreen-code: this request has used 120 of its 150 steps/)
  assert.equal(await command(guarded, 2, "echo 1.5", "1\n"), "1\n")
  await answer(limits.steps.most)
  await assert.rejects(command(guarded, 2, "echo 2", "2\n"), /this request has used its 150 steps/)
  for (let n = 1; n <= limits.steps.grace; n++) await answer(limits.steps.most + n)
  await assert.rejects(command(guarded, 3, "echo 3", "3\n"), new Error(lines.stepsOver))
  assert.deepEqual(client.asked, stopped("ses_1", lines.stepsOver))
})

const thought = "Or maybe the problem is the other way round.\n"
// The engine's news of one part of an answer: the part with its text so far, and one more piece of it.
const part = (type, text = "", answer = "msg_1") => ({
  event: { type: "message.part.updated", properties: { part: { id: `prt_${type}_${answer}`, messageID: answer, sessionID: "ses_1", type, text } } },
})
const piece = (type, delta, answer = "msg_1") => ({
  event: { type: "message.part.delta", properties: { sessionID: "ses_1", messageID: answer, partID: `prt_${type}_${answer}`, field: "text", delta } },
})

test("the guard: thinking in a circle stops the model", async () => {
  const client = engine()
  const guarded = await plugin.server({ client })
  await guarded.event(part("reasoning"))
  for (let n = 1; n < limits.thinking.repeats; n++) await guarded.event(piece("reasoning", thought))
  assert.deepEqual(client.asked, [])
  await guarded.event(piece("reasoning", thought))
  assert.deepEqual(client.asked, stopped("ses_1", lines.thinking))
  await guarded.event(piece("reasoning", thought))
  assert.equal(client.asked.length, 2)
})

test("the guard: what still comes of a stopped answer does not stop the model again, the next answer can", async () => {
  const client = engine()
  const guarded = await plugin.server({ client })
  await guarded.event(part("reasoning"))
  for (let n = 1; n <= limits.thinking.repeats; n++) await guarded.event(piece("reasoning", thought))
  assert.equal(client.asked.length, 2)
  // The engine ends the request, and only then hands over the stopped answer's last pieces.
  await guarded.event({ event: { type: "session.idle", properties: { sessionID: "ses_1" } } })
  await guarded.event(piece("reasoning", thought))
  await guarded.event(part("reasoning", thought.repeat(limits.thinking.repeats + 1)))
  assert.equal(client.asked.length, 2)
  await guarded.event(part("reasoning", thought.repeat(limits.thinking.repeats), "msg_2"))
  assert.deepEqual(client.asked.slice(2), stopped("ses_1", lines.thinking))
})

test("the guard: thinking that the engine sends whole is counted too, and an answer is not thinking", async () => {
  const client = engine()
  const guarded = await plugin.server({ client })
  await guarded.event(part("text"))
  for (let n = 1; n <= 2 * limits.thinking.repeats; n++) await guarded.event(piece("text", thought))
  await guarded.event(part("text", thought.repeat(2 * limits.thinking.repeats)))
  assert.deepEqual(client.asked, [])
  await guarded.event(part("reasoning", thought.repeat(limits.thinking.repeats)))
  assert.deepEqual(client.asked, stopped("ses_1", lines.thinking))
})

test("the guard: an engine that cannot stop the model does not break the command", async () => {
  const client = { session: { abort: async () => { throw new Error("no such chat") }, prompt: async () => ({ data: true }) } }
  const guarded = await plugin.server({ client })
  for (let n = 1; n <= 3; n++) await command(guarded, n)
  for (let n = 4; n < limits.sameResult.end; n++) await assert.rejects(command(guarded, n), /did not run this command/)
  await assert.rejects(command(guarded, limits.sameResult.end), new Error(lines.sameResult))
})

test("without the guard's file the plugin still loads, and keeps the notes from a hosted model", async () => {
  // An update caught half way: this file is the new one and the guard's is not there yet.
  const folder = mkdtempSync(join(tmpdir(), "green-code-plugin-test."))
  try {
    copyFileSync(fileURLToPath(new URL("../local-sampling.mjs", import.meta.url)), join(folder, "local-sampling.mjs"))
    const alone = (await import(pathToFileURL(join(folder, "local-sampling.mjs")).href)).default
    const bare = await alone.server({ client: engine() })
    const list = [start + notes + rules]
    await bare["experimental.chat.system.transform"]({ model: { providerID: "venice" } }, { system: list })
    assert.equal(list[0], start + rules)
    for (let n = 1; n <= 2 * limits.sameCommand.end; n++) assert.equal(await command(bare, n), "2 failed\n")
    await bare.event(part("reasoning", thought.repeat(limits.thinking.repeats)))
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})
