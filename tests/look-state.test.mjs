import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import {
  activityOf, activityText, brainRows, brainWidth, clockText, engineThemes, faceState, frameAt, gitDirty, gitEveryMs, gitWait, greeting, hintLine, hintParts, layout, lookFor, looks, mascotFor, ownGoodbye, plainPlaceholder, remarkAt, runs, shortCount, shortPath, signalAt, speedOf, statusLine, statusParts, themeChoices, themeFor, themeTitle, totalMs, windowShare, withoutDoubles, WRITE_TOOLS, writtenOf,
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

test("statusParts reads the agent, its notes, the model, where it runs and the effort", () => {
  assert.deepEqual(statusParts(["Build", "auto", "·", "qwen4-2bit", "Deep Thought", "·", "ultracode"]), {
    agent: "Build", notes: ["auto"], model: "qwen4-2bit", provider: "Deep Thought", effort: "ultracode",
  })
  assert.deepEqual(statusParts(["Plan", "·", "qwen4-2bit", "Deep Thought"]), {
    agent: "Plan", notes: [], model: "qwen4-2bit", provider: "Deep Thought", effort: undefined,
  })
  // A model may carry the name of a note or of an effort.
  assert.deepEqual(statusParts(["Build", "auto", "·", "auto", "Deep Thought", "·", "auto"]), {
    agent: "Build", notes: ["auto"], model: "auto", provider: "Deep Thought", effort: "auto",
  })
})

test("statusParts copes with a row that names less", () => {
  // The command line mode shows its name alone.
  assert.deepEqual(statusParts(["Shell"]), { agent: "Shell", notes: [], model: undefined, provider: undefined, effort: undefined })
  // A provider without a name leaves an empty text in the row.
  assert.deepEqual(statusParts(["Build", "·", "qwen4-2bit", "", "·", "fast"]), {
    agent: "Build", notes: [], model: "qwen4-2bit", provider: undefined, effort: "fast",
  })
  assert.deepEqual(statusParts([]), { agent: "", notes: [], model: undefined, provider: undefined, effort: undefined })
  assert.deepEqual(statusParts([undefined, null, ""]), { agent: "", notes: [], model: undefined, provider: undefined, effort: undefined })
})

test("hintParts parts a key from what it does", () => {
  assert.deepEqual(hintParts("ctrl+p commands"), { key: "ctrl+p", label: "commands" })
  assert.deepEqual(hintParts("tab agents"), { key: "tab", label: "agents" })
  assert.deepEqual(hintParts("esc interrupt"), { key: "esc", label: "interrupt" })
  assert.deepEqual(hintParts("esc again to interrupt"), { key: "esc", label: "again to interrupt" })
  assert.deepEqual(hintParts("esc exit shell mode"), { key: "esc", label: "exit shell mode" })
  // A key of two presses stays one key.
  assert.deepEqual(hintParts("ctrl+x a agents"), { key: "ctrl+x a", label: "agents" })
})

test("hintParts leaves other words whole", () => {
  assert.deepEqual(hintParts("10.8K (16%)"), { label: "10.8K (16%)" })
  assert.deepEqual(hintParts("/tmp/demo-shop"), { label: "/tmp/demo-shop" })
  assert.deepEqual(hintParts("commands"), { label: "commands" })
  assert.deepEqual(hintParts(" commands"), { label: " commands" })
  assert.deepEqual(hintParts(""), { label: "" })
})

test("hintLine puts the key that stops an answer, or else the key for the agents, on the left", () => {
  assert.deepEqual(hintLine([], ["tab agents", "ctrl+p commands"], 60), {
    left: [{ key: "tab", label: "agents" }],
    right: [{ key: "ctrl+p", label: "commands" }],
  })
  assert.deepEqual(hintLine(["esc interrupt"], ["10.8K (16%)", "ctrl+p commands"], 60), {
    left: [{ key: "esc", label: "interrupt" }],
    right: [{ label: "10.8K (16%)" }, { key: "ctrl+p", label: "commands" }],
  })
  // The folder of a chat follows the key.
  assert.deepEqual(hintLine(["/tmp/demo-shop"], ["tab agents", "ctrl+p commands"], 60), {
    left: [{ key: "tab", label: "agents" }, { label: "/tmp/demo-shop" }],
    right: [{ key: "ctrl+p", label: "commands" }],
  })
  assert.deepEqual(hintLine(["esc exit"], ["esc exit shell mode"], 60), {
    left: [{ label: "esc exit" }],
    right: [{ key: "esc", label: "exit shell mode" }],
  })
  assert.deepEqual(hintLine([], [], 60), { left: [], right: [] })
})

test("hintLine cuts the folder first, then drops plain words, then the key for the agents", () => {
  const folder = "/tmp/demo-shop/a/very/long/folder/name/that/goes/on"
  // 44 cells: the context and the commands take 29 with the gap, so 13 are left for the folder.
  assert.deepEqual(hintLine([folder], ["10.8K (16%)", "ctrl+p commands"], 44), {
    left: [{ label: "/tmp/demo-sh…" }],
    right: [{ label: "10.8K (16%)" }, { key: "ctrl+p", label: "commands" }],
  })
  // Too little room for a folder that says anything.
  assert.deepEqual(hintLine([folder], ["10.8K (16%)", "ctrl+p commands"], 34), {
    left: [],
    right: [{ label: "10.8K (16%)" }, { key: "ctrl+p", label: "commands" }],
  })
  assert.deepEqual(hintLine(["esc interrupt"], ["10.8K (16%)", "ctrl+p commands"], 40), {
    left: [{ key: "esc", label: "interrupt" }],
    right: [{ key: "ctrl+p", label: "commands" }],
  })
  assert.deepEqual(hintLine([], ["tab agents", "ctrl+p commands"], 20), {
    left: [],
    right: [{ key: "ctrl+p", label: "commands" }],
  })
  // The two keys a person needs stay, however little room there is.
  assert.deepEqual(hintLine(["esc interrupt"], ["ctrl+p commands"], 0), {
    left: [{ key: "esc", label: "interrupt" }],
    right: [{ key: "ctrl+p", label: "commands" }],
  })
})

test("hintLine measures with the given ruler", () => {
  const wide = (text) => [...text].length * 2
  // Each letter takes two cells: the folder is cut to half of what it would keep otherwise.
  assert.deepEqual(hintLine(["/tmp/demo-shop/project"], ["ctrl+p commands"], 60, wide).left, [{ label: "/tmp/demo-sho…" }])
})

test("signalAt runs to the end of the cable and starts again", () => {
  assert.deepEqual(signalAt(0, 60), { from: 0, cells: 0, skip: 5 })
  assert.deepEqual(signalAt(2, 60), { from: 0, cells: 2, skip: 3 })
  assert.deepEqual(signalAt(5, 60), { from: 0, cells: 5, skip: 0 })
  assert.deepEqual(signalAt(35, 60), { from: 30, cells: 5, skip: 0 })
  assert.deepEqual(signalAt(63, 60), { from: 58, cells: 2, skip: 0 })
  assert.deepEqual(signalAt(64, 60), { from: 59, cells: 1, skip: 0 })
  assert.deepEqual(signalAt(65, 60), signalAt(0, 60))
  // Never past the end, whatever the step.
  for (let step = -70; step < 200; step++) {
    const { from, cells, skip } = signalAt(step, 60)
    assert.ok(from >= 0 && cells >= 0 && skip >= 0 && from + cells <= 60 && skip + cells <= 5, `step ${step}`)
  }
})

test("signalAt shows nothing on a cable without length", () => {
  assert.deepEqual(signalAt(7, 0), { from: 0, cells: 0, skip: 0 })
  assert.deepEqual(signalAt(7, -3), { from: 0, cells: 0, skip: 0 })
  // A cable shorter than the signal shows the part that fits.
  assert.deepEqual(signalAt(4, 3), { from: 0, cells: 3, skip: 1 })
})

test("plainPlaceholder keeps the example and drops the words around it", () => {
  assert.equal(plainPlaceholder('Ask anything… "What should we work on?"'), "What should we work on?")
  assert.equal(plainPlaceholder('Run a command… "A command for the shell"'), "A command for the shell")
  assert.equal(plainPlaceholder('Ask anything… "say "hi" twice"'), 'say "hi" twice')
  // A text built another way stays as it is.
  assert.equal(plainPlaceholder("Ask anything"), "Ask anything")
  assert.equal(plainPlaceholder(""), "")
  assert.equal(plainPlaceholder(undefined), undefined)
  assert.equal(plainPlaceholder(null), null)
  const styled = { chunks: [] }
  assert.equal(plainPlaceholder(styled), styled)
})

// The engine's goodbye, built the way the engine builds it.
function engineGoodbye(title, id) {
  const label = (word) => `\x1b[90m${word.padEnd(10, " ")}\x1b[0m`
  const logo = ["  \x1b[90m\u2588\x1b[0m\x1b[48;5;235m \x1b[0m big letters", "  row 2", "  row 3", "  row 4"]
  return [...logo, "", `  ${label("Session")}\x1b[1m${title}\x1b[0m`, `  ${label("Continue")}\x1b[1mopencode -s ${id}\x1b[0m`, ""].join("\n") + "\n"
}

test("ownGoodbye keeps the title and names this product's command", () => {
  const said = ownGoodbye(engineGoodbye("Greeting and quick check-in", "ses_d42de2c87ffePZ5ALe6VEAer0d"), "green-code")
  assert.equal(said, [
    "",
    "  \x1b[90mSession   \x1b[0m\x1b[1mGreeting and quick check-in\x1b[0m",
    "  \x1b[90mContinue  \x1b[0m\x1b[1mgreen-code -s ses_d42de2c87ffePZ5ALe6VEAer0d\x1b[0m",
    "",
    "",
  ].join("\n"))
  assert.ok(!/opencode/i.test(said))
  assert.ok(!said.includes("big letters"))
})

test("ownGoodbye leaves out a title that says nothing", () => {
  for (const title of ["New session - 2026-12-28T14:59:55.123Z", "Child session - 2026-12-28T14:59:55.123Z", ""]) {
    const said = ownGoodbye(engineGoodbye(title, "ses_abc123"), "green-code")
    assert.equal(said, "\n  \x1b[90mContinue  \x1b[0m\x1b[1mgreen-code -s ses_abc123\x1b[0m\n\n", title)
  }
})

test("ownGoodbye lets nothing through that a terminal would act on", () => {
  // A title can hold anything the model wrote: a new window title, a colour, a bell.
  const said = ownGoodbye(engineGoodbye("fix \x1b]0;owned\x07 the\x1b[31m tests\u200b", "ses_abc123"), "green-code")
  const line = said.split("\n")[1]
  assert.equal(line, "  \x1b[90mSession   \x1b[0m\x1b[1mfix ]0;owned the tests\x1b[0m")
  assert.equal(said.split("\x07").length, 1)
})

test("ownGoodbye passes on every other text as it is", () => {
  const others = [
    "",
    "hello\n",
    "the command opencode -s ses_abc123 opens it",
    "  Continue  opencode -s not-a-chat\n",
    "\x1b[2J\x1b[3;1Hrun opencode -s ses_abc123 to continue\x1b[4;1Hmore of a frame",
  ]
  for (const text of others) assert.equal(ownGoodbye(text, "green-code"), text)
  const bytes = new Uint8Array([111, 112, 101, 110])
  assert.equal(ownGoodbye(bytes, "green-code"), bytes)
  assert.equal(ownGoodbye(undefined, "green-code"), undefined)
})

test("ownGoodbye keeps the end of the text as it was", () => {
  const text = engineGoodbye("A chat", "ses_abc123")
  assert.ok(ownGoodbye(text, "green-code").endsWith("ses_abc123\x1b[0m\n\n"))
  assert.ok(ownGoodbye(text.slice(0, -1), "green-code").endsWith("ses_abc123\x1b[0m\n"))
})

test("the engine's own theme is shown as standard, every other under its name", () => {
  assert.equal(themeTitle("opencode"), "standard")
  assert.equal(themeTitle("tokyonight"), "tokyonight")
  assert.equal(themeTitle("phosphor"), "phosphor")
  const shown = themeChoices(engineThemes, () => true).map((choice) => choice.title)
  assert.equal(shown.length, engineThemes.length)
  assert.ok(shown.includes("standard"))
  assert.ok(!shown.some((title) => /opencode/i.test(title)))
})

test("themeChoices lists each theme once, only those that exist, by shown name", () => {
  const there = new Set(["zenburn", "opencode", "aura", "phosphor", "Mine"])
  const choices = themeChoices(["zenburn", "opencode", "nord", "aura", "phosphor", "opencode", "Mine", "", undefined], (name) => there.has(name))
  assert.deepEqual(choices, [
    { value: "aura", title: "aura" },
    { value: "Mine", title: "Mine" },
    { value: "phosphor", title: "phosphor" },
    { value: "opencode", title: "standard" },
    { value: "zenburn", title: "zenburn" },
  ])
  assert.deepEqual(themeChoices([], () => true), [])
  assert.deepEqual(themeChoices(engineThemes, () => false), [])
})

test("the engine's themes are named once each, with its own among them", () => {
  assert.equal(new Set(engineThemes).size, engineThemes.length)
  assert.ok(engineThemes.includes("opencode"))
  for (const look of looks) assert.ok(!engineThemes.includes(look.id), look.id)
})

test("themeFor finds the first theme whose shown name holds what was typed", () => {
  const choices = themeChoices(["opencode", "tokyonight", "nord", "one-dark"], () => true)
  assert.equal(themeFor(choices, "tok"), "tokyonight")
  assert.equal(themeFor(choices, " STAND "), "opencode")
  assert.equal(themeFor(choices, "n"), "nord")
  // The engine's name finds nothing: it is not shown.
  assert.equal(themeFor(choices, "opencode"), undefined)
  assert.equal(themeFor(choices, ""), undefined)
  assert.equal(themeFor(choices, undefined), undefined)
  assert.equal(themeFor([], "x"), undefined)
})

// The shapes below are those the engine gives a plugin while a request runs, with times in milliseconds.
const question = { id: "ask", role: "user", time: { created: 1000 } }
const reply = (id, created, completed) => ({ id, role: "assistant", time: { created, completed } })
const stepStart = { id: "s1", type: "step-start" }
const stepFinish = { id: "s2", type: "step-finish", reason: "tool-calls" }
const thought = (start, end) => ({ id: "r1", type: "reasoning", text: "x", time: { start, end } })
const said = (start, end) => ({ id: "t1", type: "text", text: "x", time: { start, end } })
const call = (status, time, more = {}) => ({ id: more.id ?? "c1", type: "tool", tool: more.tool ?? "bash", state: { status, input: {}, title: more.title, time } })
const doing = (messages, parts = {}, options = {}) =>
  activityOf({ busy: true, messages, parts: (id) => parts[id] ?? [], now: 60_000, ...options })
const phaseOf = (list, options) => {
  const { phase, since, detail } = doing([question, reply("a1", 1100)], { a1: list }, options)
  return [phase, since, detail]
}

test("activityOf is empty while the chat is idle", () => {
  assert.equal(doing([question, reply("a1", 1100)], { a1: [call("running", { start: 2000 })] }, { busy: false }), undefined)
  assert.equal(doing([], {}, { busy: false }), undefined)
})

test("activityOf waits until the first part of an answer is there", () => {
  assert.deepEqual(phaseOf([]), ["waiting", 1100, undefined])
  assert.deepEqual(phaseOf([stepStart]), ["waiting", 1100, undefined])
  assert.equal(doing([question]).phase, "waiting")
  assert.equal(doing([question]).since, 1000)
})

test("activityOf in a chat with no messages counts from the first look", () => {
  const first = doing([], {}, { now: 5000 })
  assert.equal(first.phase, "waiting")
  assert.equal(first.since, 5000)
  assert.equal(doing([], {}, { now: 9000, before: first }).since, 5000)
})

test("activityOf tells thoughts and words apart", () => {
  assert.deepEqual(phaseOf([stepStart, thought(2000)]), ["thinking", 2000, undefined])
  assert.deepEqual(phaseOf([stepStart, thought(2000, 3000), said(3000)]), ["writing", 3000, undefined])
  assert.deepEqual(phaseOf([stepStart, said(2000, 3000), thought(3000)]), ["thinking", 3000, undefined])
})

test("activityOf does not wait for the model once the last words of an answer are in", () => {
  assert.deepEqual(phaseOf([stepStart, thought(2000, 3000), said(3000, 4000)]), ["writing", 3000, undefined])
  assert.deepEqual(phaseOf([stepStart, said(3000, 4000), { ...stepFinish, reason: "stop" }]), ["writing", 3000, undefined])
})

test("activityOf says nothing once the answer is closed, however long the engine stays busy", () => {
  const closed = [question, reply("a1", 1100, 4100)]
  assert.equal(doing(closed, { a1: [stepStart, said(3000, 4000), { ...stepFinish, reason: "stop" }] }), undefined)
  assert.equal(doing(closed, { a1: [stepStart, thought(2000, 3000)] }), undefined)
})

test("activityOf names the tool that runs, also while the text in front of it is still open", () => {
  assert.deepEqual(phaseOf([stepStart, said(3000), call("running", { start: 4000 })]), ["command", 4000, "bash"])
  assert.deepEqual(phaseOf([call("running", { start: 4000 }), said(3000, 5000)]), ["command", 4000, "bash"])
  assert.deepEqual(phaseOf([call("running", { start: 4000 }, { tool: "task", title: "Look around" })]), ["command", 4000, "task: Look around"])
})

test("activityOf cleans and cuts the title of a tool", () => {
  const titled = (title) => phaseOf([call("running", { start: 1 }, { tool: "task", title })])[2]
  assert.equal(titled("a\x1b[31m\nb\u202e\tc"), "task: a[31m b c")
  assert.equal(titled("x".repeat(34)), "task: " + "x".repeat(34))
  assert.equal(titled("x".repeat(35)), "task: " + "x".repeat(33) + "…")
  assert.equal([...titled("🟢".repeat(80))].length, 40)
})

test("activityOf counts a call that is being written from when it was first seen", () => {
  const list = [stepStart, said(3000), call("pending")]
  assert.deepEqual(phaseOf(list, { now: 5000 }), ["preparing", 5000, "bash"])
  const before = doing([question, reply("a1", 1100)], { a1: list }, { now: 5000 })
  assert.deepEqual(phaseOf(list, { now: 9000, before }), ["preparing", 5000, "bash"])
  // The next call starts its own count.
  const next = [stepStart, call("completed", { start: 6000, end: 7000 }), call("pending", undefined, { id: "c2", tool: "write" })]
  assert.deepEqual(phaseOf(next, { now: 9000, before }), ["preparing", 9000, "write"])
})

test("activityOf with several tools stays on the first one that still runs", () => {
  const one = (status, time) => call(status, time, { id: "c1", tool: "bash" })
  const two = (status, time) => call(status, time, { id: "c2", tool: "read" })
  assert.deepEqual(phaseOf([one("running", { start: 4000 }), two("pending")]), ["command", 4000, "bash"])
  assert.deepEqual(phaseOf([one("running", { start: 4000 }), two("running", { start: 5000 })]), ["command", 4000, "bash"])
  assert.deepEqual(phaseOf([one("running", { start: 4000 }), two("completed", { start: 5000, end: 6000 })]), ["command", 4000, "bash"])
  assert.deepEqual(phaseOf([one("completed", { start: 4000, end: 7000 }), two("running", { start: 5000 })]), ["command", 5000, "read"])
  assert.deepEqual(phaseOf([one("completed", { start: 4000, end: 7000 }), two("error", { start: 5000, end: 6000 })]), ["between", 7000, undefined])
})

test("activityOf goes on counting from the end of a command when the next answer opens", () => {
  const done = [stepStart, said(3000, 4000), call("completed", { start: 4000, end: 7000 })]
  assert.deepEqual(phaseOf(done), ["between", 7000, undefined])
  assert.deepEqual(phaseOf([...done, stepFinish]), ["between", 7000, undefined])
  const messages = [question, reply("a1", 1100, 7100), reply("a2", 7200)]
  const next = doing(messages, { a1: [...done, stepFinish] })
  assert.deepEqual([next.phase, next.since], ["between", 7000])
  assert.equal(doing(messages, { a1: [...done, stepFinish], a2: [stepStart, thought(9000)] }).phase, "thinking")
  assert.equal(doing(messages).since, 7200)
})

test("activityOf stays with a running answer when another message waits behind it", () => {
  const later = { id: "ask2", role: "user", time: { created: 5000 } }
  const running = { a1: [call("running", { start: 4000 })] }
  assert.equal(doing([question, reply("a1", 1100), later], running).phase, "command")
  // Once that answer is done or stopped, the message is what is sent.
  const sent = doing([question, reply("a1", 1100, 6000), later], running)
  assert.deepEqual([sent.phase, sent.since], ["waiting", 6000])
  const stopped = { ...reply("a1", 1100), error: { name: "MessageAbortedError" } }
  assert.deepEqual([doing([question, stopped, later], running).phase, doing([question, stopped, later], running).since], ["waiting", 5000])
})

test("activityOf is empty, never an exception, on broken input", () => {
  assert.equal(doing(undefined), undefined)
  assert.equal(doing([null]), undefined)
  assert.equal(doing([question, reply("a1", 1100)], {}, { parts: undefined }), undefined)
  assert.equal(doing([question, reply("a1", 1100)], { a1: [null] }), undefined)
  assert.equal(doing([question, reply("a1", 1100)], { a1: [{ type: "tool" }] })?.phase, "between")
})

test("activityText says each phase in plain words", () => {
  const line = (phase, detail) => activityText({ phase, since: 1000, detail }, 13_400)
  assert.equal(line("waiting"), "waiting for the model · 12 s")
  assert.equal(line("between"), "waiting for the model · 12 s")
  assert.equal(line("thinking"), "thinking · 12 s")
  assert.equal(line("writing"), "writing")
  assert.equal(line("preparing", "write"), "preparing write · 12 s")
  assert.equal(line("command", "bash"), "running bash · 12 s")
  assert.equal(line("command", ""), "running a command · 12 s")
  assert.equal(activityText(undefined, 13_400), "")
})

test("activityText shows the time from two seconds on, and minutes from sixty", () => {
  const after = (ms) => activityText({ phase: "thinking", since: 1000 }, 1000 + ms)
  assert.equal(after(0), "thinking")
  assert.equal(after(1999), "thinking")
  assert.equal(after(2000), "thinking · 2 s")
  assert.equal(after(59_999), "thinking · 59 s")
  assert.equal(after(60_000), "thinking · 1 m 00 s")
  assert.equal(after(65_000), "thinking · 1 m 05 s")
  assert.equal(after(3_725_000), "thinking · 62 m 05 s")
  // The clock was set back, or there is no time at all.
  assert.equal(after(-5000), "thinking")
  assert.equal(activityText({ phase: "thinking" }, 5000), "thinking")
})

// ---- The status line ----

const answer = (id, output, reasoning = 0, input = 5000) => ({
  id, role: "assistant", providerID: "home", modelID: "big", tokens: { input, output, reasoning, cache: { read: 0, write: 0 } },
})
const partsOf = (table) => (id) => table[id] ?? []

test("the speed is the tokens written over the time from the first word to the last", () => {
  const parts = partsOf({
    a: [{ type: "step-start" }, { type: "reasoning", time: { start: 1000, end: 2000 } }, { type: "text", time: { start: 2000, end: 5000 } }, { type: "step-finish" }],
  })
  // 300 words and 100 tokens of thinking in four seconds.
  assert.equal(speedOf([{ id: "u", role: "user" }, answer("a", 300, 100)], parts), 100)
})

test("waiting for the first word and the run of a tool are not writing", () => {
  const parts = partsOf({
    a: [
      { type: "text", time: { start: 10000, end: 12000 } },
      // The call is written when the tool starts. Its run of a minute does not count.
      { type: "tool", state: { status: "completed", time: { start: 13000, end: 73000 } } },
      { type: "tool", state: { status: "completed", time: { start: 73000, end: 74000 } } },
    ],
  })
  assert.equal(speedOf([answer("a", 300)], parts), 100)
})

test("a short answer says nothing about the speed, so the one before it counts", () => {
  const parts = partsOf({
    long: [{ type: "text", time: { start: 0, end: 4000 } }],
    few: [{ type: "text", time: { start: 5000, end: 9000 } }],
    quick: [{ type: "text", time: { start: 9000, end: 11999 } }],
  })
  // Fewer than a hundred tokens, or less than three seconds of writing.
  assert.equal(speedOf([answer("long", 400), answer("few", 99), answer("quick", 600)], parts), 100)
  assert.equal(speedOf([answer("few", 99)], parts), undefined)
  assert.equal(speedOf([answer("quick", 600)], parts), undefined)
})

test("an answer on its way has no speed yet", () => {
  const parts = partsOf({ now: [{ type: "text", time: { start: 9000 } }], before: [{ type: "text", time: { start: 0, end: 3000 } }] })
  assert.equal(speedOf([answer("before", 450), answer("now", 400)], parts), 150)
  assert.equal(speedOf([answer("now", 400)], parts), undefined)
  assert.equal(speedOf([], parts), undefined)
  assert.equal(speedOf([answer("gone", 400)], () => undefined), undefined)
})

test("the tokens written are those of every answer, thinking included", () => {
  assert.equal(writtenOf([{ role: "user" }, answer("a", 300, 100), answer("b", 20), { role: "assistant" }]), 420)
  assert.equal(writtenOf([]), 0)
})

test("the window share is what the newest answer held against its model's window", () => {
  const window = (provider, model) => (provider === "home" && model === "big" ? 65536 : undefined)
  // 5,000 given and 150 written of 65,536.
  assert.equal(windowShare([answer("a", 3000, 0, 40000), answer("b", 100, 50, 5000)], window), 8)
  assert.equal(windowShare([answer("a", 100, 0, 5000), { role: "assistant", tokens: { output: 0 } }], window), 8)
  assert.equal(windowShare([{ ...answer("a", 100), modelID: "other" }], window), undefined)
  assert.equal(windowShare([{ role: "user" }], window), undefined)
})

test("a count takes at most four signs", () => {
  assert.deepEqual([0, 950, 1000, 3200, 12345, 99960, 128000, 999600, 1200000].map(shortCount),
    ["0", "950", "1K", "3.2K", "12.3K", "100K", "128K", "1M", "1.2M"])
})

test("the time is hours and minutes with two digits each", () => {
  assert.equal(clockText(new Date(2026, 0, 2, 7, 5)), "07:05")
  assert.equal(clockText(new Date(2026, 0, 2, 17, 35)), "17:35")
})

test("a folder with any changed file is dirty", () => {
  assert.equal(gitDirty(""), false)
  assert.equal(gitDirty("\n"), false)
  assert.equal(gitDirty(" M file\n?? new\n"), true)
})

test("a folder that is slow to read is asked less often", () => {
  assert.equal(gitEveryMs, 10000)
  assert.equal(gitWait(10000, 40, false), 10000)
  // Three seconds of reading: a minute of rest, so reading is a twentieth of the time.
  assert.equal(gitWait(10000, 3000, false), 60000)
  // The time limit was hit: half as often each time, up to once in ten minutes.
  assert.equal(gitWait(10000, 5000, true), 20000)
  assert.equal(gitWait(20000, 5000, true), 40000)
  assert.equal(gitWait(400000, 5000, true), 600000)
  assert.equal(gitWait(600000, 5000, true), 600000)
  // A quick answer after that brings the usual pace back.
  assert.equal(gitWait(600000, 40, false), 10000)
})

const shownLine = (facts, room) => statusLine(facts, room).map((part) => part.text.map(([text]) => text).join("")).join(" · ")
const everything = { activity: "thinking · 12 s", share: 12, speed: 114.4, tokens: 3200, branch: "main", dirty: false, time: "17:35", folder: "proj" }

test("the row names its parts in one order", () => {
  assert.equal(shownLine(everything, 200), "thinking · 12 s · ctx 12% · 114 tok/s · 3.2K out · main ✓ · 17:35 · proj")
  assert.equal(shownLine({ ...everything, activity: "", dirty: true }, 200), "ctx 12% · 114 tok/s · 3.2K out · main ● · 17:35 · proj")
})

test("what the chat does not have is left out", () => {
  assert.equal(shownLine({ branch: "main", time: "17:35" }, 200), "main · 17:35")
  assert.equal(shownLine({ share: 0, tokens: 0, time: "17:35" }, 200), "ctx 0% · 17:35")
  assert.equal(shownLine({}, 200), "")
})

test("on a narrow row the parts go in a set order, and the activity is the last to be cut", () => {
  assert.equal(shownLine(everything, 60), "thinking · 12 s · ctx 12% · 114 tok/s · 3.2K out · main ✓")
  assert.equal(shownLine(everything, 50), "thinking · 12 s · ctx 12% · 114 tok/s · 3.2K out")
  assert.equal(shownLine(everything, 40), "thinking · 12 s · ctx 12% · 114 tok/s")
  assert.equal(shownLine(everything, 30), "thinking · 12 s · ctx 12%")
  assert.equal(shownLine(everything, 20), "thinking… · ctx 12%")
  for (const room of [60, 50, 40, 30, 20]) assert.ok([...shownLine(everything, room)].length <= room, String(room))
})

test("the parts carry their tones for the drawing", () => {
  const parts = statusLine(everything, 200)
  assert.deepEqual(parts.map((part) => part.key), ["activity", "window", "speed", "tokens", "branch", "time", "folder"])
  assert.deepEqual(parts[0].text, [["thinking · 12 s", "bright"]])
  assert.deepEqual(parts[1].text, [["ctx ", "muted"], ["12%", "plain"]])
  assert.deepEqual(statusLine({ branch: "main", dirty: true }, 200)[0].text, [["main", "plain"], [" ●", "bright"]])
})

test("with the status line, the row of the keys does not repeat the folder or the window", () => {
  assert.deepEqual(withoutDoubles(["/home/someone/proj"], ["5.3K (8%)", "ctrl+p commands"], "tab agents"),
    { left: [], right: ["tab agents", "ctrl+p commands"] })
  assert.deepEqual(withoutDoubles(["~/proj:main"], ["128K (100%)", "ctrl+p commands"], undefined), { left: [], right: ["ctrl+p commands"] })
  // What the engine says while it works stays, and so does a key that is already there.
  assert.deepEqual(withoutDoubles(["esc interrupt"], ["tab agents", "ctrl+p commands"], "tab agents"),
    { left: ["esc interrupt"], right: ["tab agents", "ctrl+p commands"] })
  assert.deepEqual(withoutDoubles(["retrying in 3s"], ["$0.02", "ctrl+p commands"], "tab agents"),
    { left: ["retrying in 3s"], right: ["$0.02", "ctrl+p commands"] })
})
