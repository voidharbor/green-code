import assert from "node:assert/strict"
import { test } from "node:test"
import {
  clean,
  createEffortWatch,
  createHostedWatch,
  createRenameWatch,
  effortChoices,
  fit,
  hintRow,
  lastUsage,
  move,
  nextValue,
  parseAutoApprove,
  parseProjectCheck,
  parseVenice,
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

test("parseVenice is on only for the word on", () => {
  for (const text of ["on", "on\n", " on \t", "on\noff"]) assert.equal(parseVenice(text), "on", text)
  for (const text of ["off", "ON", "", "yes", "venice", "\non", "on off", undefined, 1]) assert.equal(parseVenice(text), "off", String(text))
})

test("parseProjectCheck is off only for the word off on the first line", () => {
  for (const text of ["off", "off\n", "off ", " off \t", "off\non"]) assert.equal(parseProjectCheck(text), "off", text)
  for (const text of ["on", "ON", "", "yes", "OFF", "\noff", "on\noff", "on off", "off\r\n", undefined, 1]) assert.equal(parseProjectCheck(text), "on", String(text))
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

const levels = {
  low: { reasoningEffort: "none" }, medium: { reasoningEffort: "minimal" }, high: { reasoningEffort: "low" },
  xhigh: { reasoningEffort: "high" }, max: {}, ultracode: {},
}

test("effortChoices offers the levels in the order of the config, and max stands for nothing picked", () => {
  const choices = effortChoices(levels, undefined)
  assert.deepEqual(choices.values, ["low", "medium", "high", "xhigh", "max", "ultracode"])
  assert.deepEqual(choices.list, choices.values)
  assert.equal(choices.current, "max")
  assert.deepEqual(choices.notes, [
    "No thinking. The answer starts at once.",
    "A short think first.",
    "A short think, like medium. This model does not tell the two apart.",
    "Usually a longer think.",
    "The model decides how long. About as long as xhigh. The default, and what every test was run with.",
    "Asks Claude. Text leaves this computer and uses your plan.",
  ])
  for (const level of choices.values) assert.equal(effortChoices(levels, level).current, level)
  // What the program still remembers from before the levels is nothing picked.
  for (const old of ["auto", "fast"]) assert.equal(effortChoices(levels, old).current, "max")
})

test("effortChoices leaves ultracode out of the levels without a helper", () => {
  const choices = effortChoices(levels, "ultracode", false)
  assert.deepEqual(choices.values, ["low", "medium", "high", "xhigh", "max"])
  assert.equal(choices.notes.length, 5)
  assert.equal(choices.current, "max")
  assert.deepEqual(choices.list, Object.keys(levels))
})

test("effortChoices takes max before auto when a model has both", () => {
  const choices = effortChoices({ auto: {}, high: {}, max: {} }, undefined)
  assert.deepEqual(choices.values, ["auto", "high", "max"])
  assert.equal(choices.current, "max")
})

test("effortChoices does not take the levels of another provider for its own", () => {
  const choices = effortChoices({ low: { reasoningEffort: "low" }, max: { reasoningEffort: "max" } }, undefined)
  assert.deepEqual(choices.values, ["default", "low", "max"])
  assert.equal(choices.current, "default")
  assert.deepEqual(choices.notes, ["The model's own setting", "", ""])
})

test("effortChoices offers what an old config has, and auto stands for nothing picked", () => {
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

const withHelpers = { auto: {}, fast: { reasoningEffort: "none" }, ultracode: {} }

test("effortChoices offers ultracode with its own note while a helper is ready", () => {
  for (const choices of [effortChoices(withHelpers, undefined, true), effortChoices(withHelpers, undefined)]) {
    assert.deepEqual(choices.values, ["auto", "fast", "ultracode"])
    assert.equal(choices.current, "auto")
    assert.equal(
      choices.notes[2],
      "Asks Claude. Text leaves this computer and uses your plan.",
    )
  }
  assert.equal(effortChoices(withHelpers, "ultracode", true).current, "ultracode")
})

test("effortChoices leaves ultracode out without a helper", () => {
  const choices = effortChoices(withHelpers, "ultracode", false)
  assert.deepEqual(choices.values, ["auto", "fast"])
  assert.equal(choices.notes.length, 2)
  assert.equal(choices.current, "auto")
  // The program's key still goes through it, so the steps are counted with it.
  assert.deepEqual(choices.list, ["auto", "fast", "ultracode"])
  assert.equal(effortChoices(withHelpers, "fast", false).current, "fast")
})

test("effortChoices without a helper for a model that has no auto", () => {
  const choices = effortChoices({ low: {}, ultracode: {} }, "ultracode", false)
  assert.deepEqual(choices.values, ["default", "low"])
  assert.equal(choices.current, "default")
  assert.equal(effortChoices({ ultracode: {} }, "ultracode", false), undefined)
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
  assert.equal(stepsTo(["auto", "fast", "ultracode"], "ultracode", "auto"), 2)
  assert.equal(stepsTo(["low", "ultracode"], "ultracode", "auto"), 1)
  const six = Object.keys(levels)
  assert.equal(stepsTo(six, undefined, "low"), 1)
  assert.equal(stepsTo(six, "low", "max"), 4)
  assert.equal(stepsTo(six, "max", "low"), 3)
  assert.equal(stepsTo(six, "ultracode", undefined), 1)
})

// Every look is what the prompt box shows after a frame. Only what differs from a quiet start
// screen is written down in each test.
function watching(ready = true) {
  const watch = createEffortWatch(ready)
  let now = { chat: "", model: "a", effort: undefined, list: false, loaded: true, time: 0 }
  return {
    created: watch.created,
    picked: () => watch.picked(now.time),
    see: (change) => {
      now = { ...now, time: now.time + 100, ...change }
      return watch.look(now)
    },
  }
}

test("a remembered ultracode goes back when the screen starts", () => {
  const { see } = watching()
  assert.equal(see({ effort: "ultracode" }), "back")
  assert.equal(see({ effort: "auto" }), undefined)
  // The program may read its own file only after the first frame.
  const late = watching()
  assert.equal(late.see({}), undefined)
  assert.equal(late.see({ effort: "ultracode" }), "back")
})

test("ultracode goes back until the box shows another effort", () => {
  const { see } = watching()
  assert.equal(see({ effort: "ultracode" }), "back")
  assert.equal(see({}), "back")
})

test("ultracode picked with the key is told once and stays", () => {
  const { see, picked } = watching()
  see({ effort: "fast" })
  picked()
  assert.equal(see({ effort: "ultracode" }), "tell")
  assert.equal(see({}), undefined)
  assert.equal(see({ time: 60_000 }), undefined)
  picked()
  assert.equal(see({ effort: undefined }), undefined)
  // Switched on again later is told again.
  picked()
  assert.equal(see({ effort: "ultracode" }), "tell")
})

test("a frame between the key and the new effort does not lose the pick", () => {
  const { see, picked } = watching()
  see({ effort: "fast" })
  picked()
  assert.equal(see({}), undefined)
  assert.equal(see({ effort: "ultracode" }), "tell")
})

test("ultracode never stays without a helper, whatever set it", () => {
  const { see, picked } = watching(false)
  see({ effort: "fast" })
  picked()
  assert.equal(see({ effort: "ultracode" }), "back")
  see({ effort: "auto" })
  see({ list: true })
  assert.equal(see({ list: false, effort: "ultracode" }), "back")
})

test("without a helper a remembered ultracode goes back with a word, once", () => {
  const { see } = watching(false)
  assert.equal(see({ effort: "ultracode" }), "none")
  assert.equal(see({}), "back")
  assert.equal(see({ effort: "auto" }), undefined)
  // With a helper it goes back without a word: the option is still there to pick.
  assert.equal(watching(true).see({ effort: "ultracode" }), "back")
})

test("without a helper the key passes over ultracode without a word", () => {
  const { see, picked } = watching(false)
  see({ effort: "fast" })
  picked()
  assert.equal(see({ effort: "ultracode" }), "back")
  assert.equal(see({}), "back")
})

test("without a helper ultracode picked in a list of the program goes back with a word", () => {
  const { see } = watching(false)
  see({ time: 5000 })
  see({ list: true })
  assert.equal(see({ list: false, effort: "ultracode" }), "none")
})

test("ultracode picked in a list of the program stays", () => {
  const { see } = watching()
  see({ effort: "fast" })
  see({ list: true })
  assert.equal(see({ list: false, effort: "ultracode" }), "tell")
})

test("ultracode picked in the menu is told when the menu closes, and only if it is still on", () => {
  const { see, picked } = watching()
  see({ effort: "fast" })
  see({ list: true })
  picked()
  assert.equal(see({ effort: "ultracode" }), undefined)
  assert.equal(see({ time: 60_000 }), undefined)
  assert.equal(see({ list: false }), "tell")
  assert.equal(see({}), undefined)
  see({ list: true })
  picked()
  assert.equal(see({ effort: "auto" }), "off")
  assert.equal(see({ list: false }), undefined)
})

test("while the message that ultracode is on can still be read, leaving ultracode is told", () => {
  const { see, picked } = watching()
  see({ effort: "fast" })
  picked()
  assert.equal(see({ effort: "ultracode" }), "tell")
  picked()
  assert.equal(see({ effort: undefined }), "off")
  assert.equal(see({}), undefined)
  // The step back of an opened chat counts as well, once the box shows it.
  see({ effort: "fast" })
  picked()
  assert.equal(see({ effort: "ultracode" }), "tell")
  see({ chat: "old", loaded: false })
  assert.equal(see({ loaded: true }), "back")
  assert.equal(see({ effort: "auto" }), "off")
  // Later the message is gone by itself.
  picked()
  assert.equal(see({ effort: "ultracode" }), "tell")
  assert.equal(see({ time: 60_000, effort: "auto" }), undefined)
})

test("ultracode that comes with another model goes back", () => {
  const { see } = watching()
  see({ effort: "fast" })
  see({ list: true })
  assert.equal(see({ list: false, model: "b", effort: "ultracode" }), "back")
  // The box still shows it until the next frame. The closed list must not count for that look.
  assert.equal(see({}), "back")
})

test("ultracode that comes with another model goes back right after a key or a closed list too", () => {
  const key = watching()
  key.see({})
  key.picked()
  key.see({ effort: "auto" })
  assert.equal(key.see({ model: "b", effort: "ultracode" }), "back")
  const closed = watching()
  closed.see({ list: true })
  closed.see({ list: false })
  assert.equal(closed.see({ model: "b", effort: "ultracode" }), "back")
})

test("ultracode that comes with an opened chat goes back", () => {
  const { see } = watching()
  see({ list: true })
  assert.equal(see({ list: false, chat: "old", loaded: false }), undefined)
  assert.equal(see({ loaded: true, effort: "ultracode" }), "back")
})

test("a list closed while a chat is still loading is not a pick", () => {
  const { see } = watching()
  see({ chat: "old", loaded: false })
  see({ list: true })
  see({ list: false })
  assert.equal(see({ loaded: true, effort: "ultracode" }), "back")
})

test("a key pressed while a chat is still loading does not keep the ultracode of that chat", () => {
  const { see, picked } = watching()
  see({ chat: "old", loaded: false, effort: "auto" })
  picked()
  assert.equal(see({ effort: "fast" }), undefined)
  assert.equal(see({ loaded: true, effort: "ultracode" }), "back")
  // The same when the key itself got to ultracode before the messages were there.
  const early = watching()
  early.see({ chat: "old", loaded: false, effort: "fast" })
  early.picked()
  assert.equal(early.see({ effort: "ultracode" }), "tell")
  assert.equal(early.see({ loaded: true }), "back")
})

test("an old chat with ultracode goes back even when it was on before", () => {
  const { see, picked } = watching()
  picked()
  assert.equal(see({ effort: "ultracode" }), "tell")
  // Until the old chat is loaded the box shows what was picked before.
  assert.equal(see({ chat: "old", loaded: false }), undefined)
  assert.equal(see({ loaded: true }), "back")
})

test("ultracode stays when the first message makes the chat", () => {
  const { see, picked, created } = watching()
  picked()
  assert.equal(see({ effort: "ultracode" }), "tell")
  created("new")
  assert.equal(see({ chat: "new", loaded: false }), undefined)
  assert.equal(see({ loaded: true }), undefined)
  assert.equal(see({}), undefined)
  // The next chat starts with what the box shows.
  assert.equal(see({ chat: "", loaded: true }), undefined)
  // By now the first one is an old chat like any other.
  assert.equal(see({ chat: "new", loaded: true }), "back")
})

test("ultracode also stays when the news of the new chat comes late", () => {
  const { see, picked, created } = watching()
  picked()
  see({ effort: "ultracode" })
  assert.equal(see({ chat: "new", loaded: false }), undefined)
  created("new")
  assert.equal(see({ loaded: true }), undefined)
  assert.equal(see({}), undefined)
})

test("ultracode stays while the box of the same chat is gone for a question", () => {
  const { see, picked } = watching()
  see({ chat: "one", effort: "auto" })
  picked()
  assert.equal(see({ effort: "ultracode" }), "tell")
  assert.equal(see({ time: 90_000 }), undefined)
})

test("ultracode goes back when the program puts the effort of the last message back", () => {
  const { see, picked } = watching()
  see({ chat: "one", effort: "auto" })
  picked()
  see({ effort: "ultracode" })
  picked()
  see({ effort: undefined })
  assert.equal(see({ time: 90_000, effort: "ultracode" }), "back")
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

// Only what differs from a quiet start screen of a model with the new levels is written down.
function renaming(remembered) {
  const watch = createRenameWatch(remembered)
  let now = { chat: "", model: "a", effort: undefined, offered: Object.keys(levels), list: false, loaded: true, last: undefined }
  return (change) => {
    now = { ...now, ...change }
    return watch.look({ ...now, lastEffort: () => now.last })
  }
}

test("a remembered fast becomes low, with one message for all models", () => {
  const see = renaming({ a: "fast", b: "fast", c: "medium" })
  assert.equal(see({}), "tell")
  // The program read its file late and has put the old word back.
  assert.equal(see({}), "step")
  assert.equal(see({ effort: "low" }), undefined)
  assert.equal(see({ model: "b", effort: undefined }), "step")
  assert.equal(see({ effort: "low" }), undefined)
  assert.equal(see({ model: "c", effort: undefined }), undefined)
})

test("nothing picked stays when it is the person's own pick", () => {
  const see = renaming({ a: "fast" })
  see({})
  see({ effort: "low" })
  see({ effort: "ultracode" })
  assert.equal(see({ effort: undefined }), undefined)
})

test("only a remembered fast on a model that has low in its place is changed", () => {
  for (const remembered of [{}, undefined, { a: "auto" }, { a: "default" }, { b: "fast" }]) assert.equal(renaming(remembered)({}), undefined)
  assert.equal(renaming({ a: "fast" })({ offered: ["auto", "fast", "ultracode"] }), undefined)
  assert.equal(renaming({ a: "fast" })({ offered: ["low", "medium", "high", "auto", "fast"] }), undefined)
  assert.equal(renaming({ a: "fast" })({ offered: [] }), undefined)
})

test("a remembered fast waits until a list is closed, and for what was picked there", () => {
  const see = renaming({ a: "fast", b: "fast" })
  assert.equal(see({ list: true }), undefined)
  assert.equal(see({ list: false }), "tell")
  see({ effort: "low" })
  assert.equal(see({ list: true, model: "b", effort: undefined }), undefined)
  assert.equal(see({ effort: "max" }), undefined)
  assert.equal(see({ list: false }), undefined)
  assert.equal(see({ effort: undefined }), undefined)
})

test("an old chat whose last message had fast goes on with low, each time it is opened", () => {
  const see = renaming({})
  see({ effort: "medium" })
  assert.equal(see({ chat: "old", loaded: false }), undefined)
  assert.equal(see({ loaded: true, last: "fast", effort: undefined }), "tell")
  assert.equal(see({ effort: "low" }), undefined)
  // The last message is still the old one, but by now the effort is the person's.
  assert.equal(see({ effort: undefined }), undefined)
  see({ chat: "", last: undefined, effort: "high" })
  assert.equal(see({ chat: "old", last: "fast", effort: undefined }), "step")
})

test("an old chat with another effort takes the place of a remembered fast", () => {
  const see = renaming({ a: "fast" })
  assert.equal(see({ chat: "old", loaded: false }), undefined)
  assert.equal(see({ loaded: true, last: "auto" }), undefined)
  assert.equal(see({ chat: "", last: undefined }), undefined)
})

test("a model that is not ours is told once, each time the person arrives at its provider", () => {
  const watch = createHostedWatch(["ollama", "deepthought"])
  assert.equal(watch.look({ providerID: "deepthought", list: false }), undefined)
  assert.equal(watch.look({ providerID: "venice", list: false }), "tell")
  assert.equal(watch.look({ providerID: "venice", list: false }), undefined)
  // Back on our own model and there again later.
  assert.equal(watch.look({ providerID: "ollama", list: false }), undefined)
  assert.equal(watch.look({ providerID: "venice", list: false }), "tell")
  // Another provider that is not ours is told as well.
  assert.equal(watch.look({ providerID: "openrouter", list: false }), "tell")
})

test("the message about a model that is not ours waits until a list is closed", () => {
  const watch = createHostedWatch(["ollama"])
  assert.equal(watch.look({ providerID: "venice", list: true }), undefined)
  assert.equal(watch.look({ providerID: "venice", list: true }), undefined)
  assert.equal(watch.look({ providerID: "venice", list: false }), "tell")
  assert.equal(watch.look({ providerID: undefined, list: false }), undefined)
})
