import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { effortChoices } from "../config-state.mjs"
import {
  effortFor, listShown, matching, optionCells, optionLines, optionText, parseFacts, parseNotes, pickHints, pickLines, pickMarks, pickModels, placeOf,
  placeWords,
  recommendedEffort, stepIn, summary, windowFor, windowName, wrapLines,
} from "../pick-state.mjs"

const efforts = { auto: {}, fast: {}, ultracode: {} }
const model = (id, context, variants = efforts) => ({ id, name: id, limit: { context }, variants })
const providers = [
  {
    id: "home", name: "Home", models: Object.fromEntries([
      model("small", 65536), model("big-64k", 65536), model("big", 131072), model("big-256k", 262144), model("odd-64k", 65536),
    ].map((entry) => [entry.id, entry])),
  },
  { id: "away", name: "Away", models: { big: model("big", 200000, undefined) } },
]
const notes = { big: "Good at long jobs.", small: "Quick." }
const rows = pickModels(providers, "home/big", notes)
const [big, small, odd, away] = rows

test("every model is listed once, and the one green-code starts on comes first", () => {
  assert.deepEqual(rows.map((row) => `${row.providerID}/${row.id}`), ["home/big", "home/small", "home/odd-64k", "away/big"])
  assert.deepEqual(rows.map((row) => row.recommended), [true, false, false, false])
})

test("an entry named after a model and a size is a window of that model", () => {
  assert.deepEqual(big.windows.map((window) => [window.entry, window.label, window.size]),
    [["big-64k", "64k", 65536], ["big", "default", 131072], ["big-256k", "256k", 262144]])
  assert.deepEqual(big.windows.map((window) => window.recommended), [false, true, false])
})

test("without that model in the list, such an entry is a model of its own", () => {
  assert.equal(odd.id, "odd-64k")
  assert.deepEqual(odd.windows.map((window) => window.label), ["default"])
})

test("a window belongs to the model of the same provider only", () => {
  assert.deepEqual(away.windows.map((window) => window.entry), ["big"])
  assert.equal(away.provider, "Away")
})

test("a model carries its note, and none is an empty line", () => {
  assert.equal(big.note, "Good at long jobs.")
  assert.equal(odd.note, "")
})

test("names from outside lose what a terminal would act on", () => {
  const [row] = pickModels([{ id: "p", name: "P\x1b[2J", models: { m: { id: "m", name: "M\x07odel", limit: { context: 1024 } } } }])
  assert.equal(row.provider, "P[2J")
  assert.equal(row.name, "Model")
})

test("a model without a size is still listed, with the one window it has", () => {
  const [row] = pickModels([{ id: "p", models: { m: { id: "m", name: "m" } } }])
  assert.deepEqual(row.windows, [{ entry: "m", label: "default", size: undefined, recommended: true, variants: undefined }])
})

test("no providers, no rows", () => {
  assert.deepEqual(pickModels(undefined), [])
  assert.deepEqual(pickModels([]), [])
})

test("a window is named the way people say it", () => {
  assert.equal(windowName(131072), "128K")
  assert.equal(windowName(65536), "64K")
  assert.equal(windowName(200000), "200K")
  assert.equal(windowName(1000000), "1M")
  assert.equal(windowName(1048576), "1M")
  assert.equal(windowName(262144), "256K")
  assert.equal(windowName(32768), "32K")
  assert.equal(windowName(12345), "12,345")
})

test("notes are plain lines: cut short, on one line, with nothing a terminal acts on", () => {
  const long = "a".repeat(200)
  const read = parseNotes(JSON.stringify({
    one: { note: "  Good\n at\tcoding.\x1b[31m  " }, two: "A plain line works too.", three: { note: long },
    four: { note: 7 }, five: {}, six: { note: "   " }, seven: null,
  }))
  assert.deepEqual(Object.keys(read), ["one", "two", "three"])
  assert.equal(read.one, "Good at coding.[31m")
  assert.equal(read.two, "A plain line works too.")
  assert.equal(read.three.length, 80)
})

test("a file that is no table of notes gives none", () => {
  for (const text of ["", "not json", "[]", "7", "null", '"text"']) assert.deepEqual(parseNotes(text), {})
})

test("the notes in the repo are read whole, one for a model the config lists", () => {
  const shipped = parseNotes(readFileSync(new URL("../model-notes.json", import.meta.url), "utf8"))
  const config = JSON.parse(readFileSync(new URL("../opencode.json", import.meta.url), "utf8"))
  const written = JSON.parse(readFileSync(new URL("../model-notes.json", import.meta.url), "utf8"))
  assert.deepEqual(Object.keys(shipped), Object.keys(written))
  for (const [name, entry] of Object.entries(written)) assert.equal(shipped[name], entry.note, name)
  for (const id of Object.keys(config.provider.ollama.models)) {
    if (!/-[0-9]{1,4}k$/.test(id)) assert.ok(shipped[id], `a note for ${id}`)
  }
})

test("typing narrows the list by name, note or provider", () => {
  assert.deepEqual(matching(rows, "").length, 4)
  assert.deepEqual(matching(rows, " SMALL ").map((row) => row.id), ["small"])
  // A note goes by the model's name, wherever it runs.
  assert.deepEqual(matching(rows, "long jobs").map((row) => `${row.providerID}/${row.id}`), ["home/big", "away/big"])
  assert.deepEqual(matching(rows, "away").map((row) => row.providerID), ["away"])
  assert.deepEqual(matching(rows, "nothing like it"), [])
})

test("the model in use is found by its entry, a window of it too", () => {
  assert.deepEqual(placeOf(rows, { providerID: "home", modelID: "big-64k" }), { at: 0, window: big.windows[0] })
  assert.equal(placeOf(rows, { providerID: "away", modelID: "big" }).at, 3)
  assert.equal(placeOf(rows, { providerID: "home", modelID: "gone" }), undefined)
  assert.equal(placeOf(rows, undefined), undefined)
})

test("the window shown is the chosen one, else the one in use, else the recommended one", () => {
  const inUse = { providerID: "home", modelID: "big-64k" }
  assert.equal(windowFor(big, "256k", inUse).entry, "big-256k")
  assert.equal(windowFor(big, undefined, inUse).entry, "big-64k")
  assert.equal(windowFor(big, "512k", inUse).entry, "big-64k")
  assert.equal(windowFor(big, undefined, undefined).entry, "big")
  // The same entry name at another provider is not the model in use.
  assert.equal(windowFor(away, undefined, { providerID: "home", modelID: "big" }).entry, "big")
  assert.equal(windowFor(small, "64k", inUse).entry, "small")
})

const levels = { low: { reasoningEffort: "none" }, medium: { reasoningEffort: "minimal" }, high: { reasoningEffort: "low" }, xhigh: { reasoningEffort: "high" }, max: {}, ultracode: {} }

test("with the levels of today the recommended effort is max, the default", () => {
  assert.equal(recommendedEffort(effortChoices(levels, undefined)), "max")
  assert.equal(recommendedEffort(effortChoices(levels, undefined), ["low"]), "max")
  // A level the model cannot do is never the recommended one.
  assert.equal(recommendedEffort({ values: ["low", "high"] }, ["low"]), "high")
  assert.equal(effortFor(effortChoices(levels, undefined), undefined, undefined, ["low"]), "max")
  assert.equal(effortFor(effortChoices(levels, undefined), "low", undefined, ["low"]), "low")
})

test("what the file says about a model's effort is read as plain lines and level names", () => {
  const facts = parseFacts(JSON.stringify({
    still: { note: "x", effort: "  Does not\nthink.\x1b[2J " }, broken: { effort: "low does not work.", avoid: ["low", 7, "UP PER", "x".repeat(40)] },
    plain: { note: "only a note" }, text: "a line", nothing: null, only: { avoid: ["fast"] },
  }))
  assert.deepEqual(facts, {
    still: { effort: "Does not think.[2J", avoid: [] }, broken: { effort: "low does not work.", avoid: ["low"] }, only: { effort: "", avoid: ["fast"] },
  })
  for (const text of ["", "not json", "[]", "7"]) assert.deepEqual(parseFacts(text), {})
  const [row] = pickModels([{ id: "p", models: { m: { id: "m", name: "m" } } }], "", {}, { m: { effort: "No levels.", avoid: ["low"] } })
  assert.equal(row.effortNote, "No levels.")
  assert.deepEqual(row.avoid, ["low"])
  assert.deepEqual(pickModels([{ id: "p", models: { m: { id: "m", name: "m" } } }])[0].avoid, [])
})

test("the facts in the repo name models and levels the config has", () => {
  const text = readFileSync(new URL("../model-notes.json", import.meta.url), "utf8")
  const config = JSON.parse(readFileSync(new URL("../opencode.json", import.meta.url), "utf8"))
  const models = config.provider.ollama.models
  for (const [name, fact] of Object.entries(parseFacts(text))) {
    // A model the server has and this file does not list yet is fine. A level nobody has is not.
    const variants = Object.keys((models[name] ?? Object.values(models)[0]).variants)
    for (const level of fact.avoid) assert.ok(variants.includes(level), `${name} avoids ${level}`)
  }
})

test("a choice that does not work on a model has a cross", () => {
  assert.equal(optionText({ text: "low", on: false, star: false, off: true }), " ✗ low  ")
  assert.equal(optionText({ text: "low", on: true, star: false, off: true }), "[✗ low] ")
  assert.equal(optionText({ text: "max", on: false, star: true, off: false }), " ★ max  ")
})

test("the recommended effort lets the model decide", () => {
  assert.equal(recommendedEffort(effortChoices(efforts, undefined)), "auto")
  assert.equal(recommendedEffort(effortChoices({ low: {}, high: {} }, undefined)), "default")
  assert.equal(recommendedEffort(undefined), undefined)
})

test("the effort shown is the chosen one, else the one in use, else the recommended one", () => {
  const choices = effortChoices(efforts, "fast")
  assert.equal(effortFor(choices, "ultracode", "fast"), "ultracode")
  assert.equal(effortFor(choices, undefined, "fast"), "fast")
  assert.equal(effortFor(choices, undefined, undefined), "auto")
  assert.equal(effortFor(choices, "max", undefined), "auto")
  assert.equal(effortFor(undefined, "fast", "fast"), undefined)
  // Without a helper ultracode is not offered, so it cannot be shown.
  assert.equal(effortFor(effortChoices(efforts, "ultracode", false), "ultracode", "ultracode"), "auto")
})

test("left and right go round", () => {
  const values = ["a", "b", "c"]
  assert.equal(stepIn(values, "a", 1), "b")
  assert.equal(stepIn(values, "c", 1), "a")
  assert.equal(stepIn(values, "a", -1), "c")
  assert.equal(stepIn(values, "gone", 1), "b")
  assert.equal(stepIn([], "a", 1), "a")
})

test("the message after a pick names all three", () => {
  assert.equal(summary(big, big.windows[1], "auto"), "big · 128K · auto")
  assert.equal(summary(big, big.windows[0], undefined), "big · 64K")
  assert.equal(summary(pickModels([{ id: "p", models: { m: { id: "m", name: "m" } } }])[0], undefined, undefined), "m")
})

test("the picked choice is in brackets and the recommended one has a star", () => {
  assert.equal(optionText({ text: "128K", on: true, star: true }), "[★ 128K] ")
  assert.equal(optionText({ text: "64K", on: false, star: false }), " 64K  ")
  assert.equal(optionText({ text: "auto", on: false, star: true }), " ★ auto  ")
  // Picked or not, a choice takes the same room, so the row does not move under the pointer.
  assert.equal(optionText({ text: "fast", on: true, star: false }).length, optionText({ text: "fast", on: false, star: false }).length)
})

test("choices that do not fit side by side go on in the next row", () => {
  const values = ["low", "medium", "high", "auto", "fast", "ultracode"].map((text) => ({ text, on: false, star: text === "auto" }))
  const names = (room) => optionLines(values, room).map((line) => line.map((value) => value.text).join(" "))
  assert.deepEqual(names(100), ["low medium high auto fast ultracode"])
  assert.deepEqual(names(24), ["low medium high", "auto fast", "ultracode"])
  assert.deepEqual(names(34), ["low medium high auto", "fast ultracode"])
  // A choice wider than the row still gets a row of its own.
  assert.deepEqual(names(2).length, 6)
  assert.deepEqual(optionLines([], 40), [[]])
})

test("a text goes on at the next word, and a cut one says so", () => {
  const text = "131,072 tokens. The window green-code uses unless you pick another. No reload."
  assert.deepEqual(wrapLines(text, 100, 3), [text])
  assert.deepEqual(wrapLines(text, 34, 3), ["131,072 tokens. The window", "green-code uses unless you pick", "another. No reload."])
  assert.deepEqual(wrapLines(text, 34, 2), ["131,072 tokens. The window", "green-code uses unless you pick…"])
  assert.deepEqual(wrapLines(text, 34, 1), ["131,072 tokens. The window…"])
  for (const line of wrapLines(text, 20, 2)) assert.ok(line.length <= 20, line)
  assert.deepEqual(wrapLines("", 20, 2), [])
  assert.deepEqual(wrapLines("  two   spaces  ", 20, 2), ["two spaces"])
})

test("the keys are one row, or two on a narrow screen", () => {
  assert.deepEqual(pickHints(false, false), ["↑↓ model · ←→ window · tab effort · enter to use · esc to go back"])
  assert.deepEqual(pickHints(false, true), ["↑↓ model · ←→ window · tab effort", "enter to use · esc to go back"])
  assert.equal(pickHints(true, true)[1], "enter to use · esc to clear")
  assert.equal(pickHints(true, false)[0].endsWith("esc to clear"), true)
  assert.equal(pickMarks, "● in use  ★ recommended")
})

test("the room the choices of a row take is counted with their brackets and stars", () => {
  const values = [{ text: "64K", on: false, star: false }, { text: "128K", on: true, star: true }]
  assert.equal(optionCells(values), " 64K  ".length + "[★ 128K] ".length)
  assert.equal(optionCells([]), 0)
})

const drawn = (lines) => lines.map((line) => (line.gap ? "" : line.head ?? line.info ?? `${line.recent ? "recent " : ""}${line.row.providerID}/${line.row.id}`))
// Two places of green-code's own and one that is not.
const places = [
  { id: "paid", name: "Paid", models: { far: model("far", 200000, undefined) } },
  { id: "deepthought", name: "Server", models: { big: model("big", 131072), "big-64k": model("big-64k", 65536), small: model("small", 65536) } },
  { id: "ollama", name: "Here", models: { tiny: model("tiny", 32768) } },
]
const placed = pickModels(places, "deepthought/big", notes)
const [serverBig, far, serverSmall, tiny] = placed

test("each place says by itself where a chat with its models goes", () => {
  assert.equal(placeWords("ollama"), "on this computer, free")
  // A chat with a model of the server leaves the computer too, so nothing here says "local".
  assert.equal(placeWords("deepthought"), "on your sign-in server, free")
  assert.equal(placeWords("venice"), "paid, the chat is sent there")
  for (const id of ["ollama", "deepthought", "venice"]) assert.ok(!/local|stays/.test(placeWords(id)), id)
})

test("the list has a section for each place where models run, green-code's own first", () => {
  assert.deepEqual(placed.map((row) => `${row.providerID}/${row.id}`), ["deepthought/big", "paid/far", "deepthought/small", "ollama/tiny"])
  assert.deepEqual(drawn(pickLines(placed)), [
    "Server · on your sign-in server, free", "deepthought/big", "deepthought/small",
    "Here · on this computer, free", "ollama/tiny",
    "Paid · paid, the chat is sent there", "paid/far",
  ])
})

test("with room for it, an empty line stands before every section but the first", () => {
  const recent = [{ providerID: "deepthought", modelID: "small" }]
  assert.deepEqual(drawn(pickLines(placed, recent, "", true)), [
    "Recent", "recent deepthought/small", "",
    "Server · on your sign-in server, free", "deepthought/big", "deepthought/small", "",
    "Here · on this computer, free", "ollama/tiny", "",
    "Paid · paid, the chat is sent there", "paid/far",
  ])
  assert.equal(drawn(pickLines(placed, [], "small", true))[0], "Server · on your sign-in server, free")
})

test("the models used last come first, newest first, each once, and only those that are offered", () => {
  const recent = [
    { providerID: "paid", modelID: "far" }, { providerID: "deepthought", modelID: "big-64k" }, { providerID: "gone", modelID: "x" },
    { providerID: "deepthought", modelID: "big" }, { providerID: "ollama", modelID: "tiny" },
  ]
  assert.deepEqual(drawn(pickLines(placed, recent)).slice(0, 4), ["Recent", "recent paid/far", "recent deepthought/big", "recent ollama/tiny"])
  // A window of a model is that model, whichever of the two was used.
  assert.equal(pickLines(placed, recent)[2].row, serverBig)
  assert.equal(pickLines(placed, recent)[1].row, far)
})

test("no more than five recent models are shown, and none makes no section", () => {
  const many = pickModels([{ id: "ollama", name: "P", models: Object.fromEntries("abcdefg".split("").map((id) => [id, model(id, 1024)])) }])
  const recent = "gfedcba".split("").map((modelID) => ({ providerID: "ollama", modelID }))
  assert.deepEqual(drawn(pickLines(many, recent)).slice(0, 7),
    ["Recent", "recent ollama/g", "recent ollama/f", "recent ollama/e", "recent ollama/d", "recent ollama/c", "P · on this computer, free"])
  assert.equal(drawn(pickLines(many, []))[0], "P · on this computer, free")
  assert.equal(drawn(pickLines(many, undefined))[0], "P · on this computer, free")
})

test("a paid place goes by name, green-code's own keeps the order it was given", () => {
  const mixed = Object.fromEntries(["Qwen 10", "aion", "Qwen 9", "GLM 5.2"].map((name) => [name, model(name, 131072, undefined)]))
  const listed = pickModels([{ id: "paid", name: "Paid", models: mixed }, { id: "ollama", name: "Here", models: mixed }], "", {})
  const names = (id) => pickLines(listed).filter((line) => line.row?.providerID === id).map((line) => line.row.name)
  assert.deepEqual(names("paid"), ["aion", "GLM 5.2", "Qwen 9", "Qwen 10"])
  assert.deepEqual(names("ollama"), ["Qwen 10", "aion", "Qwen 9", "GLM 5.2"])
})

test("typing narrows the sections and leaves the recent ones out, so a model is found once", () => {
  const recent = [{ providerID: "paid", modelID: "far" }]
  assert.deepEqual(drawn(pickLines(placed, recent, "far")), ["Paid · paid, the chat is sent there", "paid/far"])
  assert.deepEqual(drawn(pickLines(placed, recent, "small")), ["Server · on your sign-in server, free", "deepthought/small"])
  assert.deepEqual(drawn(pickLines(placed, recent, "i")), [
    "Server · on your sign-in server, free", "deepthought/big", "deepthought/small", "Here · on this computer, free", "ollama/tiny", "Paid · paid, the chat is sent there", "paid/far",
  ])
  assert.deepEqual(pickLines(placed, recent, "nothing like it"), [])
  assert.deepEqual(pickLines([], recent), [])
  assert.equal(serverSmall.id, "small")
  assert.equal(tiny.providerID, "ollama")
})

test("a paid place lists every model, however many, and the screen shows a part at a time", () => {
  const crowd = { id: "crowd", name: "Crowd", models: Object.fromEntries(Array.from({ length: 131 }, (_, at) => [`c-${at}`, model(`c-${at}`, 131072, undefined)])) }
  const listed = pickModels([places[1], crowd], "deepthought/big", notes)
  const lines = pickLines(listed)
  assert.deepEqual(drawn(lines).slice(0, 5), ["Server · on your sign-in server, free", "deepthought/big", "deepthought/small", "Crowd · paid, the chat is sent there", "crowd/c-0"])
  assert.equal(lines.filter((line) => line.row?.providerID === "crowd").length, 131)
  assert.equal(lines.some((line) => line.info), false)
  // Typed, its models are found like any other, and its name alone lists them all.
  assert.deepEqual(drawn(pickLines(listed, [], "c-130")), ["Crowd · paid, the chat is sent there", "crowd/c-130"])
  assert.equal(pickLines(listed, [], "crowd").filter((line) => line.row).length, 131)
  // The list on the screen is a box of a size the eye takes in, not the length of the list.
  assert.equal(listShown, 20)
})
