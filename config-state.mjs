// The /config menu's rules, kept apart from the drawing so they can be tested without a terminal.

const referenceColumn = 48
const pointerCells = 4

// Some letters take two places on the screen. The engine runs on Bun, which can count them;
// the tests run on Node, which cannot.
const cells = globalThis.Bun?.stringWidth ?? ((text) => [...text].length)

// Names of models, servers and folders come from outside, and a terminal acts on such characters.
export const clean = (text) => text.replace(/[\p{Cc}\p{Cf}]/gu, "")

export function visible(rows, query) {
  const wanted = query.toLowerCase()
  return rows.filter((row) => row.name.toLowerCase().includes(wanted))
}

export function move(index, by, count) {
  return Math.max(0, Math.min(index + by, count - 1))
}

// Which rows fit in `height`. One line goes to the count of rows below when there are any, and
// one to the count above. `from` is the first row shown until now: the list only moves when the
// pointer would leave it.
export function windowOf(index, count, height, from = 0) {
  if (count <= height) return { start: 0, end: count, more: 0 }
  const endOf = (start) => {
    const room = height - (start > 0 ? 1 : 0)
    return count - start <= room ? count : start + room - 1
  }
  // The list may have become shorter than where the pointer still is.
  const pointed = Math.min(index, count - 1)
  let start = Math.min(from, pointed, count - height + 1)
  // Hiding only the first row saves nothing, its line goes to the count above.
  if (start === 1) start = 0
  while (pointed >= endOf(start)) start++
  return { start, end: endOf(start), more: count - endOf(start) }
}

export function nextValue(row) {
  const values = row?.values ?? []
  return values[(values.indexOf(row?.value) + 1) % values.length]
}

// Like the launcher, read the first line and drop spaces and tabs at its ends.
function firstLine(text) {
  if (typeof text !== "string") return ""
  return text.split("\n", 1)[0].replace(/^[ \t]+|[ \t]+$/g, "")
}

export function parseAutoApprove(text) {
  return firstLine(text) === "off" ? "off" : "on"
}

export function parseProjectCheck(text) {
  return firstLine(text) === "on" ? "on" : "off"
}

export function fit(text, max) {
  if (cells(text) <= max) return text
  if (max < 1) return ""
  const opens = " ›"
  const end = text.endsWith(opens) && max > opens.length + 1 ? opens : ""
  const letters = [...text]
  while (cells(letters.join("")) > max - end.length - 1) letters.pop()
  return letters.join("").trimEnd() + "…" + end
}

// The one place where all values start. It moves left on a narrow screen, but never past the
// middle: from there on the names and the values are shortened.
export function valueColumn(width, rows) {
  const widest = Math.max(0, ...rows.map((row) => cells(row.value)))
  return Math.min(referenceColumn, Math.max(width - 2 - widest, Math.floor(width / 2)))
}

export const nameRoom = (column) => column - pointerCells - 2

export function hintRow(pieces, max) {
  let shown = pieces
  while (shown.length > 1 && cells(shown.join(" · ")) > max) shown = shown.slice(1)
  return fit(shown.join(" · "), max)
}

const effortNotes = {
  auto: "The model decides how long to think",
  fast: "No thinking first, the answer starts at once",
  default: "The model's own setting",
}

// What a model offers as effort, for /effort and for the Effort row. With nothing picked the
// model decides, which is what "auto" asks for, so only a model without "auto" needs a word for it.
export function effortChoices(variants, picked) {
  const list = Object.keys(variants ?? {})
  if (list.length === 0) return
  const nothing = list.includes("auto") ? "auto" : "default"
  const values = list.includes("auto") ? list : [nothing, ...list]
  return {
    list,
    values,
    current: list.includes(picked) ? picked : nothing,
    notes: values.map((value) => effortNotes[value] ?? ""),
  }
}

// The program's key for the effort goes through the list, then to "nothing picked", then round.
export function stepsTo(list, current, wanted) {
  const size = list.length + 1
  const place = (value) => (list.includes(value) ? list.indexOf(value) : size - 1)
  return (place(wanted) - place(current) + size) % size
}

export function lastUsage(messages) {
  if (!Array.isArray(messages)) return
  const answer = messages.findLast((message) => message.role === "assistant" && message.tokens?.output > 0)
  if (!answer) return
  const { input, output, reasoning, cache } = answer.tokens
  const tokens = input + output + reasoning + cache.read + cache.write
  return { tokens, providerID: answer.providerID, modelID: answer.modelID }
}
