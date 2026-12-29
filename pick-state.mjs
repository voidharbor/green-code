// The rules of the one screen for model, window and effort, kept apart from the drawing so they
// can be tested without a terminal.
import { clean } from "./config-state.mjs"

const windowLabel = /^[0-9]{1,4}k$/
const noteSigns = 80

// Some letters take two places on the screen. The engine runs on Bun, which can count them;
// the tests run on Node, which cannot.
const cells = globalThis.Bun?.stringWidth ?? ((text) => [...text].length)

// model-notes.json says in one plain line what a model is for. The file may come from a server
// one day, so nothing in it is trusted: a line is text, cut short, and never more than that.
export function parseNotes(text) {
  let table
  try {
    table = JSON.parse(text)
  } catch {
    return {}
  }
  if (!table || typeof table !== "object" || Array.isArray(table)) return {}
  const notes = {}
  for (const [name, entry] of Object.entries(table)) {
    const note = oneLine(typeof entry === "string" ? entry : entry?.note)
    if (note) notes[name] = note
  }
  return notes
}

// A line from the file: on one row, cut short, with nothing a terminal acts on.
function oneLine(text) {
  if (typeof text !== "string") return ""
  return [...clean(text.replace(/\s+/g, " ")).trim()].slice(0, noteSigns).join("")
}

// Besides what it is for, the file can say a word about a model's effort: that the levels change
// nothing on it, or, with `avoid`, which of them do not work on it.
export function parseFacts(text) {
  let table
  try {
    table = JSON.parse(text)
  } catch {
    return {}
  }
  if (!table || typeof table !== "object" || Array.isArray(table)) return {}
  const facts = {}
  for (const [name, entry] of Object.entries(table)) {
    if (!entry || typeof entry !== "object") continue
    const effort = oneLine(entry.effort)
    const avoid = Array.isArray(entry.avoid) ? entry.avoid.filter((level) => typeof level === "string" && /^[a-z]{1,16}$/.test(level)) : []
    if (effort || avoid.length) facts[name] = { effort, avoid }
  }
  return facts
}

// 131,072 tokens are "128K", the name people know a window by. A place that counts in round
// thousands gets those: 200,000 are "200K", and a million or 1,048,576 are "1M".
export function windowName(size) {
  for (const unit of [1024, 1000]) {
    if (size % (unit * unit) === 0) return `${size / (unit * unit)}M`
    if (size % unit === 0 && size / unit < 1000) return `${size / unit}K`
  }
  return size.toLocaleString("en-US")
}

function windowSize(model) {
  const size = Number(model?.limit?.context)
  return Number.isInteger(size) && size > 0 ? size : undefined
}

// Every model once, with the windows it can be had in. An entry named MODEL-64k is a window of
// MODEL when MODEL is listed too, the way the launcher and /context name them. The model
// green-code starts on comes first and is the recommended one, and its own entry is the
// recommended window of every model.
export function pickModels(providers, defaultModel = "", notes = {}, facts = {}) {
  const rows = []
  for (const provider of providers ?? []) {
    const models = provider.models ?? {}
    const windowOf = (id) => {
      const cut = id.lastIndexOf("-")
      const base = cut > 0 && windowLabel.test(id.slice(cut + 1)) ? id.slice(0, cut) : ""
      return base && models[base] ? { base, label: id.slice(cut + 1) } : undefined
    }
    for (const [id, model] of Object.entries(models)) {
      if (windowOf(id)) continue
      const windows = [{ entry: id, label: "default", size: windowSize(model), recommended: true, variants: model.variants }]
      for (const [other, entry] of Object.entries(models)) {
        const window = windowOf(other)
        if (window?.base !== id) continue
        windows.push({ entry: other, label: window.label, size: windowSize(entry), recommended: false, variants: entry.variants })
      }
      rows.push({
        providerID: provider.id,
        provider: clean(String(provider.name ?? provider.id)),
        id,
        name: clean(String(model.name ?? id)),
        note: notes[id] ?? "",
        effortNote: facts[id]?.effort ?? "",
        avoid: facts[id]?.avoid ?? [],
        recommended: `${provider.id}/${id}` === defaultModel,
        windows: windows.filter((window) => window.size !== undefined || window.entry === id).sort((a, b) => (a.size ?? 0) - (b.size ?? 0)),
      })
    }
  }
  // Stable: the rest stays in the order the server gave.
  return rows.sort((a, b) => Number(b.recommended) - Number(a.recommended))
}

// What is typed narrows the list by name, by what the model is for and by where it runs.
export function matching(rows, query) {
  const wanted = query.trim().toLowerCase()
  if (!wanted) return rows
  return rows.filter((row) => [row.name, row.id, row.note, row.provider].some((text) => text.toLowerCase().includes(wanted)))
}

const recentShown = 5

// What a place where models run is, in a few plain words. Each line has to be true by itself:
// a person picks here where their work goes. green-code has two places of its own, the computer
// itself and the server a person signed in to, and a chat with a model of that server leaves the
// computer too. Any other place is a service that is paid.
export const ownPlaces = { ollama: "on this computer, free", deepthought: "on your sign-in server, free" }
export const placeWords = (providerID) => ownPlaces[providerID] ?? "paid, the chat is sent there"

// The list as it is drawn: first the models used last, then one section for each place where
// models run, under a line that says what that place is. green-code's own places come first.
// Every model of every place is in it, a paid service's hundred too: the screen shows a part of
// the list at a time and moves through it, so the length of the list is not the screen's size.
// A paid service names its models in no order a person could follow, so there they go by name.
// `recent` is the engine's own list of the models used last, newest first. What is typed
// narrows the sections and leaves the recent ones out, so a model is found once.
const byName = (a, b) => a.name.localeCompare(b.name, "en", { numeric: true, sensitivity: "base" })
export function pickLines(rows, recent = [], query = "", gaps = false) {
  const lines = []
  // With `gaps` an empty line stands before every section but the first.
  const head = (text) => {
    if (gaps && lines.length) lines.push({ gap: true })
    lines.push({ head: text })
  }
  if (!query.trim()) {
    const seen = new Set()
    for (const used of recent) {
      const place = placeOf(rows, used)
      if (!place || seen.has(place.at)) continue
      if (seen.size === 0) head("Recent")
      seen.add(place.at)
      lines.push({ row: rows[place.at], recent: true })
      if (seen.size === recentShown) break
    }
  }
  const found = matching(rows, query)
  const own = (id) => id in ownPlaces
  // Stable: places of one kind stay in the order they were given.
  const places = [...new Set(found.map((row) => row.providerID))].sort((a, b) => Number(own(b)) - Number(own(a)))
  for (const id of places) {
    const section = found.filter((row) => row.providerID === id)
    if (!own(id)) section.sort(byName)
    head(`${section[0].provider} · ${placeWords(id)}`)
    for (const row of section) lines.push({ row, recent: false })
  }
  return lines
}

// Where the model in use is: its row, and the window it runs in.
export function placeOf(rows, inUse) {
  for (const [at, row] of rows.entries()) {
    if (row.providerID !== inUse?.providerID) continue
    const window = row.windows.find((window) => window.entry === inUse.modelID)
    if (window) return { at, window }
  }
}

// The window shown for a model: what the person chose on this screen if the model has it, else
// the one in use when this is the model in use, else the recommended one.
export function windowFor(row, chosen, inUse) {
  return row.windows.find((window) => window.label === chosen)
    ?? (row.providerID === inUse?.providerID ? row.windows.find((window) => window.entry === inUse.modelID) : undefined)
    ?? row.windows.find((window) => window.recommended)
    ?? row.windows[0]
}

// No effort was ever measured for one model against another, so the recommended one is the same
// for all: the model decides for itself. `choices` is what effortChoices answers.
// "max" is that level by its new name, "auto" by its old one. A level the model cannot do is
// never the recommended one.
export function recommendedEffort(choices, avoid = []) {
  const values = (choices?.values ?? []).filter((value) => !avoid.includes(value))
  return ["max", "auto"].find((value) => values.includes(value)) ?? values[0]
}

// The same for the effort. `current` is the effort of the model in use, and nothing for any other.
export function effortFor(choices, chosen, current, avoid = []) {
  if (!choices) return
  if (choices.values.includes(chosen)) return chosen
  return choices.values.includes(current) ? current : recommendedEffort(choices, avoid)
}

// Left and right, and round at the ends.
export function stepIn(values, current, by) {
  if (values.length === 0) return current
  const at = values.indexOf(current)
  return values[(Math.max(at, 0) + by + values.length) % values.length]
}

// What the message says after a pick.
export function summary(row, window, effort) {
  return [row.name, window?.size === undefined ? "" : windowName(window.size), effort ?? ""].filter(Boolean).join(" · ")
}

// One choice of the window row or the effort row as it is drawn: the picked one in brackets, the
// recommended one with a star.
export function optionText({ text, on, star, off }) {
  // A cross for a choice that does not work on this model.
  const word = (star ? "★ " : off ? "✗ " : "") + text
  return on ? `[${word}] ` : ` ${word}  `
}

// The choices side by side, going on in the next row when one does not fit.
export function optionLines(values, room) {
  const lines = [[]]
  let used = 0
  for (const value of values) {
    const wide = cells(optionText(value))
    if (used > 0 && used + wide > room) {
      lines.push([])
      used = 0
    }
    lines.at(-1).push(value)
    used += wide
  }
  return lines
}

// A text in rows of `room` places that go on at the next word, no more than `most` of them.
// What does not fit ends in a mark, so a cut sentence is not taken for a whole one.
export function wrapLines(text, room, most) {
  const lines = []
  let line = ""
  for (const word of text.split(" ").filter(Boolean)) {
    if (line && cells(line) + 1 + cells(word) > room) {
      lines.push(line)
      line = word
    } else {
      line = line ? `${line} ${word}` : word
    }
  }
  if (line) lines.push(line)
  if (lines.length <= most) return lines
  const kept = lines.slice(0, most)
  const last = [...kept[most - 1]]
  while (last.length && cells(last.join("")) > room - 1) last.pop()
  kept[most - 1] = last.join("").trimEnd() + "…"
  return kept
}

// The keys of the screen, in one row or, on a narrow screen, in two.
export function pickHints(searching, twoRows) {
  const keys = ["↑↓ model", "←→ window", "tab effort", "enter to use", searching ? "esc to clear" : "esc to go back"]
  return twoRows ? [keys.slice(0, 3).join(" · "), keys.slice(3).join(" · ")] : [keys.join(" · ")]
}

// What the two marks of a row mean.
export const pickMarks = "● in use  ★ recommended"

// How many places on the screen the choices of one row take.
export const optionCells = (values) => values.reduce((sum, value) => sum + cells(optionText(value)), 0)

// How many rows of the list are shown at a time. A list as tall as a large screen is a wall of
// small letters, so it stops at a size the eye takes in, and the rest is moved through.
export const listShown = 20
