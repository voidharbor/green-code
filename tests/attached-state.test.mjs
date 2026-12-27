import assert from "node:assert/strict"
import { test } from "node:test"
import { ago, entries, parseNote, strip, who } from "../attached-state.mjs"

const second = 1000
const minute = 60 * second
const now = 1_000 * minute
const own = 900

const run = (pid, agent, age, more = {}) => ({ pid, agent, kind: "run", startedMs: now - age, alive: true, ...more })
const screen = (pid, agent, age, more = {}) => run(pid, agent, age, { kind: "screen", ...more })
const names = (notes) => entries(notes, now, own).map((entry) => entry.name)
const row = (pieces) => pieces.map((piece) => piece.text).join("")

test("parseNote reads the two lines the launcher writes", () => {
  assert.deepEqual(parseNote("claude-code\nrun\n"), { agent: "claude-code", kind: "run" })
  assert.deepEqual(parseNote("person\nscreen"), { agent: "person", kind: "screen" })
  assert.deepEqual(parseNote("codex\nattach\n"), { agent: "codex", kind: "attach" })
  assert.equal(parseNote(`${"a".repeat(40)}\nrun\n`).agent.length, 40)
})

test("parseNote refuses everything else", () => {
  const odd = [
    "", "claude", "claude\n", "claude-c", "claude\nserve\n", "claude\nrun\nmore\n", "claude\nrun\n\n", "\nrun\n",
    "Claude\nrun\n", "-claude\nrun\n", "cla ude\nrun\n", "a\u001b[31m\nrun\n", "claude\r\nrun\r\n", " claude\nrun\n",
    `${"a".repeat(41)}\nrun\n`, undefined, null, 5, {}, ["claude\nrun\n"],
  ]
  for (const text of odd) assert.equal(parseNote(text), undefined, JSON.stringify(text))
})

test("who picks the mark and the name", () => {
  assert.deepEqual(who("claude-code"), { mark: "claude", name: "claude" })
  assert.deepEqual(who("claude"), { mark: "claude", name: "claude" })
  assert.deepEqual(who("codex"), { mark: "codex", name: "codex" })
  assert.deepEqual(who("gemini"), { mark: "gemini", name: "gemini" })
  assert.deepEqual(who("person"), { mark: "you", name: "you" })
  assert.deepEqual(who("green-code"), { mark: "agent", name: "green-code" })
  assert.deepEqual(who("a-very-long-agent-name"), { mark: "agent", name: "a-very-long-" })
  // A name that is also a word every object knows.
  assert.deepEqual(who("constructor"), { mark: "agent", name: "constructor" })
})

test("who answers agent for anything without a name", () => {
  for (const agent of ["program", "opencode", "", undefined, null, 5, {}, "No Such", "\u001b[31m"]) {
    assert.deepEqual(who(agent), { mark: "agent", name: "agent" })
  }
})

test("ago uses the largest whole unit", () => {
  assert.equal(ago(0), "0 s")
  assert.equal(ago(12 * second), "12 s")
  assert.equal(ago(59_999), "59 s")
  assert.equal(ago(minute), "1 min")
  assert.equal(ago(4 * minute + 59 * second), "4 min")
  assert.equal(ago(60 * minute - 1), "59 min")
  assert.equal(ago(120 * minute), "2 h")
})

test("ago survives a clock that was set back", () => {
  assert.equal(ago(-5 * minute), "0 s")
  assert.equal(ago(NaN), "0 s")
  assert.equal(ago(undefined), "0 s")
})

test("entries: runs and attaches, then other screens, then this screen, each oldest first", () => {
  const list = entries([
    screen(own, "person", 60 * minute),
    screen(5, "gemini", 12 * minute),
    screen(6, "helper", 30 * minute),
    run(2, "codex", 12 * second),
    run(3, "claude-code", 4 * minute),
    run(4, "program", 2 * minute, { kind: "attach" }),
  ], now, own)
  assert.deepEqual(list, [
    { key: "3", mark: "claude", name: "claude", state: "working", status: "running 4 min" },
    { key: "4", mark: "agent", name: "agent", state: "working", status: "running 2 min" },
    { key: "2", mark: "codex", name: "codex", state: "working", status: "running 12 s" },
    { key: "6", mark: "agent", name: "helper", state: "attached", status: "open 30 min" },
    { key: "5", mark: "gemini", name: "gemini", state: "attached", status: "open 12 min" },
    { key: "900", mark: "you", name: "you", state: "attached", status: "this screen" },
  ])
})

test("entries: this screen is you, whoever opened it and however", () => {
  for (const note of [screen(own, "claude-code", minute), run(own, "person", minute, { kind: "attach" })]) {
    assert.deepEqual(entries([note], now, own), [
      { key: "900", mark: "you", name: "you", state: "attached", status: "this screen" },
    ])
  }
})

test("entries: a run that ended shows as finished for 5 seconds", () => {
  const ended = (ago) => entries([run(1, "codex", minute, { alive: false, endedMs: now - ago })], now, own)
  assert.deepEqual(ended(0), [{ key: "1", mark: "codex", name: "codex", state: "done", status: "finished" }])
  assert.equal(ended(4999).length, 1)
  assert.equal(ended(5000).length, 0)
  // The clock was set back a little, or by a lot, just after the end.
  assert.equal(ended(-1500).length, 1)
  assert.equal(ended(-60 * minute).length, 0)
  // It had ended before anyone looked.
  assert.deepEqual(entries([run(1, "codex", minute, { alive: false })], now, own), [])
})

test("entries: a finished run keeps its place and its number until it is gone", () => {
  const first = run(1, "claude", 9 * minute, { alive: false, endedMs: now - second })
  assert.deepEqual(names([run(2, "claude", 5 * minute), first]), ["claude", "claude 2"])
  assert.equal(entries([run(2, "claude", 5 * minute), first], now, own)[0].status, "finished")
})

test("entries: the same name twice gets a number, and this screen keeps the plain one", () => {
  assert.deepEqual(names([run(1, "claude-code", 3), run(2, "claude", 2), run(3, "claude", 1)]),
    ["claude", "claude 2", "claude 3"])
  assert.deepEqual(names([screen(own, "person", 9), screen(1, "person", 5), run(2, "person", 1)]),
    ["you 2", "you 3", "you"])
  // Two names that are the same only after the cut.
  assert.deepEqual(names([run(1, "long-helper-one", 2), run(2, "long-helper-other", 1)]),
    ["long-helper-", "long-helper- 2"])
})

test("entries: odd input never throws", () => {
  for (const notes of [undefined, null, 5, "notes", {}, [], [null, undefined, 5, "x"]]) {
    assert.deepEqual(entries(notes, now, own), [])
  }
  assert.equal(entries([{ pid: 1, alive: true }], now, own)[0].name, "agent")
  assert.equal(entries([run(1, "codex", 0, { startedMs: undefined })], now, undefined)[0].status, "running 0 s")
})

const two = entries([run(1, "claude", 4 * minute), screen(own, "person", minute)], now, own)
const four = entries([
  run(1, "claude", 4 * minute), run(2, "codex", 12 * second), run(3, "claude", minute), screen(own, "person", minute),
], now, own)

test("strip shows the whole sentence when there is room", () => {
  assert.equal(row(strip(two, 76)), "   claude running 4 min  │     you this screen")
  assert.equal(row(strip(two, 46)).length, 46)
})

test("strip shortens step by step", () => {
  assert.equal(row(strip(four, 76)), "   claude (4 min)  │     claude 2 (1 min)  │     codex (12 s)  │     you")
  assert.equal(row(strip(four, 60)), "   claude    claude2    codex    you")
  assert.equal(row(strip(four, 32)), "   claude    claude2    codex +1")
  assert.equal(row(strip(four, 31)), "   claude    claude2 +2")
  assert.equal(row(strip(four, 12)), "   claude +3")
  assert.deepEqual(strip(four, 11), [])
})

test("strip never gets wider than asked and names every part", () => {
  const many = entries(Array.from({ length: 40 }, (_, i) => run(i + 1, ["claude", "codex", "helper"][i % 3], i)), now, own)
  for (let width = -1; width < 200; width++) {
    for (const list of [two, four, many]) assert.ok(row(strip(list, width)).length <= Math.max(0, width), `${width}`)
  }
  const pieces = strip(two, 76)
  assert.deepEqual(pieces.map((piece) => piece.role), ["mark", "name", "status", "line", "mark", "name", "status"])
  assert.equal(pieces[0].entry, two[0])
  assert.equal(pieces[0].text, "  ")
  assert.equal(pieces[5].entry, two[1])
})

test("strip of a finished run says so", () => {
  const list = entries([run(1, "codex", minute, { alive: false, endedMs: now })], now, own)
  assert.equal(row(strip(list, 76)), "   codex finished")
  assert.deepEqual(strip([], 76), [])
  assert.deepEqual(strip(undefined, 76), [])
})
