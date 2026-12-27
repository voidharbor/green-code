import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import {
  brainRows,
  brainWidth,
  lookFor,
  looks,
  mascotFor,
  faceState,
  frameAt,
  greeting,
  layout,
  remarkAt,
  runs,
  shortPath,
  totalMs,
  WRITE_TOOLS,
} from "../look-state.mjs"

const buddy = JSON.parse(readFileSync(new URL("../buddy.json", import.meta.url), "utf8"))

test("bundled looks have matching themes, default characters and explicit overrides", () => {
  assert.equal(looks.length, 4)
  assert.equal(lookFor("custom"), undefined)
  assert.equal(mascotFor("custom", "../../bad"), "bold")
  for (const look of looks) {
    const file = (look.id === "phosphor" ? "../" : "../looks/") + look.id + ".json"
    const theme = JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8"))
    assert.match(theme.defs[theme.theme.primary], /^#[0-9A-F]{6}$/i)
    assert.equal(look.scale.split(" ").length, 12)
    assert.equal(mascotFor(look.id, "auto"), look.mascot)
    for (const choice of ["buddy", "core", "visor", "bold"]) assert.equal(mascotFor(look.id, choice), choice)
  }
})

test("the green looks show plain text in their green and what stands out in another colour", () => {
  for (const file of ["../phosphor.json", "../looks/matrix-green.json"]) {
    const { theme } = JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8"))
    for (const key of ["text", "markdownText", "markdownCodeBlock", "syntaxVariable"]) assert.equal(theme[key], theme.primary, file + " " + key)
    for (const key of ["markdownHeading", "markdownStrong", "markdownCode", "syntaxKeyword"]) assert.notEqual(theme[key], theme.primary, file + " " + key)
  }
})

test("the brain fits the terminal and both drawing modes keep fixed widths", () => {
  const art = JSON.parse(readFileSync(new URL("../looks/brain.json", import.meta.url), "utf8"))
  assert.equal(brainWidth(80, 50), 0)
  assert.equal(brainWidth(160, 24), 0)
  for (let w = 30; w <= 220; w += 3) {
    for (let h = 14; h <= 64; h++) {
      const width = brainWidth(w, h)
      if (width) {
        assert.ok(art[width] && width + 66 <= w)
        assert.ok(art[width].length / 2 + 16 <= h)
      }
    }
  }
  for (const [width, samples] of Object.entries(art)) {
    assert.equal(samples.length, Number(width) * 2 / 3)
    assert.ok(samples.every((row) => /^[0-9ab]+$/.test(row) && row.length === Number(width)))
    for (const look of looks) for (const mode of ["blocks", "ascii"]) {
      const rows = brainRows(samples, look.id, mode, 5)
      assert.equal(rows.length, samples.length / 2)
      for (const row of rows) {
        assert.equal(row.map((run) => run.text).join("").length, Number(width))
        assert.ok(row.every((run) => run.fg >= 0 && run.fg < 12 && run.bg >= 0 && run.bg < 12))
      }
    }
  }
})

const first = { ms: 100, rows: ["a"], fg: ["G"], bg: ["."] }
const second = { ms: 200, rows: ["b"], fg: ["G"], bg: ["."] }
const frames = [first, second]

test("totalMs adds up every frame", () => {
  assert.equal(totalMs(frames), 300)
  assert.equal(totalMs([]), 0)
})

test("frameAt loops by default", () => {
  assert.equal(frameAt(frames, 0), first)
  assert.equal(frameAt(frames, 99), first)
  assert.equal(frameAt(frames, 100), second)
  assert.equal(frameAt(frames, 299), second)
  assert.equal(frameAt(frames, 300), first)
  assert.equal(frameAt(frames, 700), second)
})

test("frameAt holds the last frame when it does not loop", () => {
  assert.equal(frameAt(frames, 0, false), first)
  assert.equal(frameAt(frames, 99, false), first)
  assert.equal(frameAt(frames, 100, false), second)
  assert.equal(frameAt(frames, 299, false), second)
  assert.equal(frameAt(frames, 300, false), second)
  assert.equal(frameAt(frames, 99999, false), second)
})

test("frameAt still gives a frame when the clock was set back", () => {
  assert.equal(frameAt(frames, -1), second)
  assert.equal(frameAt(frames, -250), first)
  assert.equal(frameAt(frames, -1, false), first)
})

test("runs merges neighbours with the same colours and maps the palette", () => {
  const palette = { ".": "#000000", G: "#28FF78", U: "#13683C" }
  const frame = { ms: 100, rows: ["ab  c", "xyz"], fg: ["GGGGU", "GGG"], bg: [".....", "..U"] }
  assert.deepEqual(runs(frame, palette), [
    [
      { text: "ab  ", fg: "#28FF78", bg: "#000000" },
      { text: "c", fg: "#13683C", bg: "#000000" },
    ],
    [
      { text: "xy", fg: "#28FF78", bg: "#000000" },
      { text: "z", fg: "#28FF78", bg: "#13683C" },
    ],
  ])
})

test("runs keeps every character of the real frames", () => {
  for (const part of [buddy.big, buddy.phone, buddy.face]) {
    for (const frame of Object.values(part.states).flat()) {
      const rows = runs(frame, buddy.palette)
      assert.deepEqual(rows.map((row) => row.map((run) => run.text).join("")), frame.rows)
      for (const run of rows.flat()) {
        assert.match(run.fg, /^#[0-9a-f]{6}$/i)
        assert.match(run.bg, /^#[0-9a-f]{6}$/i)
      }
    }
  }
})

test("layout picks by height first, then width", () => {
  assert.equal(layout(69, 30), "narrow")
  assert.equal(layout(70, 30), "wide")
  assert.equal(layout(200, 19), "bare")
  assert.equal(layout(200, 20), "wide")
  assert.equal(layout(46, 19), "bare")
})

test("greeting uses a cleaned up name", () => {
  assert.equal(greeting("alex"), "Hello, Alex.")
  assert.equal(greeting("  alex o'neil-smith \n"), "Hello, Alex o'neil-smith.")
  assert.equal(greeting("élodie"), "Hello, Élodie.")
  assert.equal(greeting("a\u001b[31mb"), "Hello, A31mb.")
})

test("greeting cuts a long name to 20 characters", () => {
  assert.equal(greeting("x".repeat(200)), `Hello, X${"x".repeat(19)}.`)
  assert.equal(greeting(`${"x".repeat(19)} alex`), `Hello, X${"x".repeat(18)}.`)
})

test("greeting without a usable name is just Hello", () => {
  for (const name of ["", "   ", "\u001b\u0007", "@!", undefined, null, 42, {}]) assert.equal(greeting(name), "Hello.")
})

test("remarkAt moves on every eight seconds and starts over", () => {
  const remarks = ["one", "two"]
  assert.equal(remarkAt([], 5), "")
  assert.equal(remarkAt(undefined, 5), "")
  assert.equal(remarkAt(remarks, 0), "one")
  assert.equal(remarkAt(remarks, 7999), "one")
  assert.equal(remarkAt(remarks, 8000), "two")
  assert.equal(remarkAt(remarks, 16000), "one")
  assert.equal(remarkAt(remarks, 100, 100), "two")
  assert.equal(remarkAt(remarks, -1), "two")
})

test("shortPath shows the home folder as ~", () => {
  assert.equal(shortPath("/home/alex/a/b", "/home/alex", 40), "~/a/b")
  assert.equal(shortPath("/home/alex/a/b", "/home/alex/", 40), "~/a/b")
  assert.equal(shortPath("/home/alex", "/home/alex", 40), "~")
  assert.equal(shortPath("/home/alexander/a", "/home/alex", 40), "/home/alexander/a")
  assert.equal(shortPath("/srv/a", "", 40), "/srv/a")
  assert.equal(shortPath("/srv/a", undefined, 40), "/srv/a")
  assert.equal(shortPath("/srv/a", "/", 40), "/srv/a")
  assert.equal(shortPath(undefined, "/home/alex", 40), "")
})

test("shortPath cuts the middle of a long path", () => {
  const long = "/home/alex/projects/a-very-long-folder-name/inside/another/one"
  assert.equal(shortPath(long, "/home/alex", 11), "~/pro…r/one")
  for (const max of [40, 20, 11, 10, 2, 1]) {
    const cut = shortPath(long, "/home/alex", max)
    assert.equal(cut.length, max)
    assert.equal(cut.split("…").length, 2)
  }
  assert.equal(shortPath("/srv/abcde", "/home/alex", 10), "/srv/abcde")
  assert.equal(shortPath(long, "/home/alex", 0), "")
})

// The shapes below follow SessionStatus, Message and ToolPart in @opencode-ai/sdk/v2.
const chat = "ses_1"
const now = 1_000_000
const time = { start: 1, end: 2 }

const toolStates = {
  pending: { status: "pending", input: {}, raw: "" },
  running: { status: "running", input: { filePath: "a.txt" }, time: { start: 1 } },
  completed: { status: "completed", input: {}, output: "ok", title: "a.txt", metadata: {}, time },
  error: { status: "error", input: {}, error: "File not found", time },
}

function tool(name, status) {
  return {
    id: "prt_2",
    sessionID: chat,
    messageID: "msg_2",
    type: "tool",
    callID: "call_1",
    tool: name,
    state: toolStates[status],
  }
}

const text = { id: "prt_3", sessionID: chat, messageID: "msg_2", type: "text", text: "Done." }
const user = { id: "msg_1", sessionID: chat, role: "user", time: { created: 1 } }
const assistant = { id: "msg_2", sessionID: chat, role: "assistant", time: { created: 2 }, parentID: "msg_1" }
const busy = { type: "busy" }
const retry = { type: "retry", attempt: 1, message: "No answer", next: now + 1000 }

function state({ status, messages = [user, assistant], parts = {} }) {
  return {
    session: {
      status: (id) => (id === chat ? status : undefined),
      messages: (id) => (id === chat ? messages : []),
    },
    part: (id) => parts[id] ?? [],
  }
}

const face = (options, finishedAt) => faceState(state(options), chat, finishedAt, now)

test("faceState is thinking while the chat is busy", () => {
  assert.equal(face({ status: busy, messages: [] }), "thinking")
  assert.equal(face({ status: busy }), "thinking")
  assert.equal(face({ status: retry }), "thinking")
  assert.equal(face({ status: busy, parts: { msg_2: [tool("bash", "running")] } }), "thinking")
  assert.equal(face({ status: busy, parts: { msg_2: [tool("write", "completed")] } }), "thinking")
  assert.equal(face({ status: busy, parts: { msg_2: [tool("edit", "error")] } }), "thinking")
  assert.equal(face({ status: busy }, now - 100), "thinking")
})

test("faceState is writing while a file tool is pending or running", () => {
  assert.deepEqual(WRITE_TOOLS, ["write", "edit", "apply_patch", "multiedit", "patch"])
  for (const name of WRITE_TOOLS) {
    assert.equal(face({ status: busy, parts: { msg_2: [tool(name, "pending")] } }), "writing")
    assert.equal(face({ status: busy, parts: { msg_2: [tool(name, "running")] } }), "writing")
  }
  // Tools can run side by side, so the file tool need not be the last part.
  assert.equal(face({ status: busy, parts: { msg_2: [tool("write", "running"), tool("bash", "running")] } }), "writing")
})

test("faceState looks only at the newest assistant message", () => {
  const newer = { ...assistant, id: "msg_4" }
  const messages = [user, assistant, { ...user, id: "msg_3" }, newer]
  assert.equal(face({ status: busy, messages, parts: { msg_2: [tool("write", "running")] } }), "thinking")
  assert.equal(face({ messages, parts: { msg_2: [tool("write", "error")], msg_4: [text] } }), "idle")
  assert.equal(face({ messages: [user, { ...assistant, error: { name: "UnknownError", data: { message: "x" } } }, newer] }), "idle")
})

test("faceState is error when the last answer or its last tool failed", () => {
  const failed = { ...assistant, error: { name: "UnknownError", data: { message: "No answer" } } }
  assert.equal(face({ status: { type: "idle" }, messages: [user, failed] }), "error")
  assert.equal(face({ messages: [user, failed] }, now - 100), "error")
  assert.equal(face({ messages: [user, failed, { ...user, id: "msg_3" }] }), "error")
  assert.equal(face({ parts: { msg_2: [tool("bash", "error"), text] } }), "error")
  const stopped = { ...assistant, error: { name: "MessageAbortedError", data: { message: "stopped" } } }
  assert.equal(face({ status: { type: "idle" }, messages: [user, stopped] }), "idle")
  assert.equal(face({ messages: [user, stopped], parts: { msg_2: [tool("bash", "error")] } }, now - 100), "idle")
  assert.equal(face({ parts: { msg_2: [tool("bash", "error"), tool("bash", "completed")] } }), "idle")
})

test("faceState is done for six seconds after the answer, then idle", () => {
  assert.equal(face({ status: { type: "idle" } }, now), "done")
  assert.equal(face({}, now - 5999), "done")
  assert.equal(face({}, now - 6000), "idle")
  assert.equal(face({}, undefined), "idle")
  assert.equal(face({}, null), "idle")
})

test("faceState is idle without a chat", () => {
  assert.equal(faceState(state({ status: busy }), undefined, now, now), "idle")
  assert.equal(faceState(state({ status: busy }), "", now, now), "idle")
})

test("faceState is idle, never an exception, on broken input", () => {
  const odd = [
    undefined,
    null,
    {},
    { session: {} },
    { session: { status: () => busy } },
    { session: { status: () => busy, messages: () => undefined }, part: () => [] },
    { session: { status: () => busy, messages: () => [null] }, part: () => [] },
    { session: { status: () => busy, messages: () => [assistant] }, part: () => undefined },
    { session: { status: () => busy, messages: () => [assistant] }, part: () => [{ type: "tool", tool: "write" }] },
    { session: { status: () => busy, messages: () => [assistant] }, part: () => [null] },
    { session: { status: () => { throw new Error("not ready") } } },
  ]
  for (const value of odd) assert.equal(faceState(value, chat, now, now), "idle")
})
