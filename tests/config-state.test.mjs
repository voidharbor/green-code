import assert from "node:assert/strict"
import { test } from "node:test"
import {
  clean,
  effortChoices,
  fit,
  hintRow,
  lastUsage,
  move,
  nextValue,
  parseAutoApprove,
  parseProjectCheck,
  stepsTo,
  valueColumn,
  visible,
  windowOf,
} from "../config-state.mjs"

const names = (rows) => rows.map((row) => row.name)
const rows = [
  { name: "Auto-approve permissions", value: "on" },
  { name: "Model", value: "Small one ›" },
  { name: "Reduce motion", value: "off" },
]

test("visible keeps the rows whose name contains the query", () => {
  assert.deepEqual(names(visible(rows, "auto")), ["Auto-approve permissions"])
  assert.deepEqual(names(visible(rows, "MO")), ["Model", "Reduce motion"])
  assert.deepEqual(names(visible(rows, "reduce m")), ["Reduce motion"])
  assert.deepEqual(visible(rows, ""), rows)
  assert.deepEqual(visible(rows, "nothing like it"), [])
  // The query is text, not a pattern.
  assert.deepEqual(visible(rows, ".*"), [])
})

test("move stops at both ends", () => {
  assert.equal(move(0, 1, 3), 1)
  assert.equal(move(2, 1, 3), 2)
  assert.equal(move(0, -1, 3), 0)
  assert.equal(move(1, 50, 3), 2)
  assert.equal(move(1, -50, 3), 0)
  assert.equal(move(0, 1, 0), 0)
  // The list got shorter while the pointer was further down.
  assert.equal(move(9, 0, 3), 2)
})

test("windowOf shows everything when it fits", () => {
  assert.deepEqual(windowOf(0, 5, 5), { start: 0, end: 5, more: 0 })
  assert.deepEqual(windowOf(4, 5, 9), { start: 0, end: 5, more: 0 })
  assert.deepEqual(windowOf(0, 0, 9), { start: 0, end: 0, more: 0 })
})

test("windowOf gives one row to the count of what is left", () => {
  assert.deepEqual(windowOf(0, 49, 35), { start: 0, end: 34, more: 15 })
  assert.deepEqual(windowOf(33, 49, 35), { start: 0, end: 34, more: 15 })
  // From here on a row at the top says how many are above.
  assert.deepEqual(windowOf(34, 49, 35), { start: 2, end: 35, more: 14 })
  assert.deepEqual(windowOf(48, 49, 35), { start: 15, end: 49, more: 0 })
})

test("windowOf stays where it was while the pointer is in it", () => {
  assert.deepEqual(windowOf(20, 49, 35, 10), { start: 10, end: 43, more: 6 })
  assert.deepEqual(windowOf(10, 49, 35, 10), { start: 10, end: 43, more: 6 })
  assert.deepEqual(windowOf(9, 49, 35, 10), { start: 9, end: 42, more: 7 })
  assert.deepEqual(windowOf(1, 49, 35, 10), { start: 0, end: 34, more: 15 })
})

test("windowOf ends when the list got shorter than where the pointer was", () => {
  assert.deepEqual(windowOf(31, 25, 17), windowOf(24, 25, 17))
  assert.deepEqual(windowOf(31, 25, 17, 20), windowOf(24, 25, 17, 20))
  assert.deepEqual(windowOf(31, 3, 17), { start: 0, end: 3, more: 0 })
})

test("windowOf always holds the pointer and never asks for more rows than there are", () => {
  for (let height = 3; height < 14; height++) {
    for (let count = 0; count < 24; count++) {
      let from = 0
      const down = [...Array(count).keys()]
      for (const index of [...down, ...down.toReversed()]) {
        const { start, end, more } = windowOf(index, count, height, from)
        const label = `${index} of ${count} in ${height} from ${from}`
        assert.ok(start <= index && index < end, label)
        assert.equal(more, count - end, label)
        const used = (start > 0 ? 1 : 0) + (end - start) + (more > 0 ? 1 : 0)
        assert.ok(used <= height, label)
        if (count >= height) assert.equal(used, height, label)
        from = start
      }
    }
  }
})

test("nextValue goes round", () => {
  assert.equal(nextValue({ value: "on", values: ["on", "off"] }), "off")
  assert.equal(nextValue({ value: "off", values: ["on", "off"] }), "on")
  assert.equal(nextValue({ value: "b", values: ["a", "b", "c"] }), "c")
  assert.equal(nextValue({ value: "c", values: ["a", "b", "c"] }), "a")
  assert.equal(nextValue({ value: "something else", values: ["a", "b"] }), "a")
})

test("nextValue has nothing for a row that opens a list", () => {
  assert.equal(nextValue({ value: "Small one ›" }), undefined)
  assert.equal(nextValue({ value: "x", values: [] }), undefined)
  assert.equal(nextValue(undefined), undefined)
})

test("parseAutoApprove is off only for the word off", () => {
  for (const text of ["off", "off\n", "  off  \n", "\toff", "off\nmore"]) assert.equal(parseAutoApprove(text), "off", text)
  for (const text of ["on", "", "\noff", "offf", "of f", "no", "OFF", "Off\r\n", "off\r\n", undefined, null, 0]) assert.equal(parseAutoApprove(text), "on", String(text))
})

test("parseProjectCheck is on only for the word on", () => {
  for (const text of ["on", "on\n", " on \t", "on\noff"]) assert.equal(parseProjectCheck(text), "on", text)
  for (const text of ["off", "ON", "", "yes", "\non", "on off", "on\r\n", undefined, 1]) assert.equal(parseProjectCheck(text), "off", String(text))
})

test("fit shortens with one ellipsis", () => {
  assert.equal(fit("Reduce motion", 13), "Reduce motion")
  assert.equal(fit("Reduce motion", 12), "Reduce moti…")
  assert.equal(fit("Reduce motion", 8), "Reduce…")
  assert.equal(fit("Reduce motion", 1), "…")
  assert.equal(fit("Reduce motion", 0), "")
  // The sign that the value opens a list stays.
  assert.equal(fit("A long model name ›", 12), "A long mo… ›")
  assert.equal(fit("A long model name ›", 2), "A…")
})

test("clean takes out what a terminal could act on", () => {
  const [escape, bell, rightToLeft] = [27, 7, 0x202e].map((code) => String.fromCodePoint(code))
  assert.equal(clean(`a${escape}[31mb${bell}${rightToLeft}c`), "a[31mbc")
  assert.equal(clean("Zoë's 模型 · 1"), "Zoë's 模型 · 1")
})

test("valueColumn is where the reference has it when there is room", () => {
  assert.equal(valueColumn(110, rows), 48)
  assert.equal(valueColumn(200, rows), 48)
  assert.equal(valueColumn(110, []), 48)
})

test("valueColumn moves left only as far as the widest value needs", () => {
  assert.equal(valueColumn(60, [{ name: "a", value: "x".repeat(20) }]), 38)
  assert.equal(valueColumn(60, [{ name: "a", value: "x".repeat(90) }]), 30)
  assert.equal(valueColumn(30, rows), 17)
})

test("hintRow drops keys from the front, so the way out and the note stay", () => {
  const pieces = ["↓ to navigate", "↑ to switch tabs", "esc to go back"]
  assert.equal(hintRow(pieces, 106), "↓ to navigate · ↑ to switch tabs · esc to go back")
  assert.equal(hintRow(pieces, 48), "↑ to switch tabs · esc to go back")
  assert.equal(hintRow([...pieces, "from the next start"], 40), "esc to go back · from the next start")
  assert.equal(hintRow(pieces, 9), "esc to g…")
  assert.equal(hintRow([], 9), "")
})

test("effortChoices offers what the model has, and auto stands for nothing picked", () => {
  const variants = { auto: {}, fast: { reasoningEffort: "none" } }
  assert.deepEqual(effortChoices(variants, undefined), {
    list: ["auto", "fast"],
    values: ["auto", "fast"],
    current: "auto",
    notes: ["The model decides how long to think", "No thinking first, the answer starts at once"],
  })
  assert.equal(effortChoices(variants, "fast").current, "fast")
})

test("effortChoices adds a word for nothing picked when the model has no auto", () => {
  const choices = effortChoices({ low: {}, high: {} }, undefined)
  assert.deepEqual(choices.values, ["default", "low", "high"])
  assert.deepEqual(choices.list, ["low", "high"])
  assert.equal(choices.current, "default")
  assert.deepEqual(choices.notes, ["The model's own setting", "", ""])
  assert.equal(effortChoices({ low: {}, high: {} }, "high").current, "high")
})

test("effortChoices has nothing for a model with one effort", () => {
  assert.equal(effortChoices({}, undefined), undefined)
  assert.equal(effortChoices(undefined, "fast"), undefined)
})

test("stepsTo counts the presses of a key that goes through a list and then to nothing", () => {
  const list = ["auto", "fast"]
  assert.equal(stepsTo(list, undefined, "auto"), 1)
  assert.equal(stepsTo(list, undefined, "fast"), 2)
  assert.equal(stepsTo(list, "auto", "fast"), 1)
  assert.equal(stepsTo(list, "fast", "auto"), 2)
  assert.equal(stepsTo(list, "fast", undefined), 1)
  assert.equal(stepsTo(list, "fast", "fast"), 0)
  assert.equal(stepsTo([], undefined, undefined), 0)
})

test("lastUsage reads the newest answer that has a size", () => {
  const answer = (input, output, more = {}) => ({
    role: "assistant",
    providerID: "ollama",
    modelID: "small",
    tokens: { input, output, reasoning: 5, cache: { read: 100, write: 10 } },
    ...more,
  })
  assert.deepEqual(lastUsage([answer(1, 1), { role: "user" }, answer(1000, 20)]), {
    tokens: 1135,
    providerID: "ollama",
    modelID: "small",
  })
  // An answer that is still being written has no size yet.
  assert.equal(lastUsage([answer(1000, 20), answer(0, 0)]).tokens, 1135)
  assert.equal(lastUsage([]), undefined)
  assert.equal(lastUsage([{ role: "assistant" }, { role: "user" }]), undefined)
  assert.equal(lastUsage(undefined), undefined)
})
