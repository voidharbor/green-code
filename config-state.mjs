// The /config menu's rules, kept apart from the drawing so they can be tested without a terminal.
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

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

export const settingsFolder = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "green-code")
export const saveError = "This could not be saved. The settings folder cannot be written to."

export function readSetting(name) {
  try {
    return readFileSync(join(settingsFolder, name), "utf8")
  } catch {
    return ""
  }
}

// Replace in one step so a start at the same moment never reads half a file.
// A null choice restores the default by removing the setting.
export function saveSetting(name, next) {
  const file = join(settingsFolder, name)
  if (next === null) return rmSync(file, { force: true })
  mkdirSync(settingsFolder, { recursive: true, mode: 0o700 })
  chmodSync(settingsFolder, 0o700)
  const draft = `${file}.${process.pid}`
  writeFileSync(draft, `${next}\n`, { mode: 0o600, flag: "wx" })
  try {
    renameSync(draft, file)
  } catch (error) {
    rmSync(draft, { force: true })
    throw error
  }
}

// Like the launcher, read the first line and drop spaces and tabs at its ends.
function firstLine(text) {
  if (typeof text !== "string") return ""
  return text.split("\n", 1)[0].replace(/^[ \t]+|[ \t]+$/g, "")
}

export function parseAutoApprove(text) {
  return firstLine(text) === "off" ? "off" : "on"
}

export const parseProjectCheck = parseAutoApprove

// Like the launcher reads its file "venice": the models of Venice AI are listed only for the word on.
export function parseVenice(text) {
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

// The levels of green-code's own models. What is said here was measured on the real model.
const levelNotes = {
  low: "No thinking. The answer starts at once.",
  medium: "A short think first.",
  high: "A short think, like medium. This model does not tell the two apart.",
  xhigh: "Usually a longer think.",
  max: "The model decides how long. About as long as xhigh. The default, and what every test was run with.",
}

// The names auto and fast are from before there were levels. A config may still have them.
const effortNotes = {
  auto: "The model decides how long to think",
  fast: "No thinking first, the answer starts at once",
  default: "The model's own setting",
  ultracode: "Asks Claude. Text leaves this computer and uses your plan.",
}

export const helperEffort = "ultracode"

// Another provider's model can have levels of the same names, with what that provider means by
// them. Its "max" is something to ask for, while the one of green-code's own models sends nothing.
const hasLevels = (variants) => Boolean(variants?.max) && Object.keys(variants.max).length === 0

// What a model offers as effort, for /effort and for the Effort row. With nothing picked the
// model decides, which is what "max" asks for and "auto" did before it, so only a model without
// either needs a word for it. `list` is what the program's own key goes through. That holds
// ultracode without a helper too.
export function effortChoices(variants, picked, helpersReady = true) {
  const list = Object.keys(variants ?? {})
  const offered = helpersReady ? list : list.filter((value) => value !== helperEffort)
  if (offered.length === 0) return
  const own = hasLevels(variants)
  const nothing = own ? "max" : list.includes("auto") ? "auto" : "default"
  const values = nothing === "default" ? [nothing, ...offered] : offered
  return {
    list,
    values,
    current: offered.includes(picked) ? picked : nothing,
    notes: values.map((value) => (own ? levelNotes[value] : undefined) ?? effortNotes[value] ?? ""),
  }
}

// The program's key for the effort goes through the list, then to "nothing picked", then round.
export function stepsTo(list, current, wanted) {
  const size = list.length + 1
  const place = (value) => (list.includes(value) ? list.indexOf(value) : size - 1)
  return (place(wanted) - place(current) + size) % size
}

const pickCountsMs = 1000

// How long the message that ultracode is on can be read.
export const onMessageMs = 8000

// Keeps ultracode from being on by accident. The program remembers the last effort of a model
// and also takes over the one of a chat that is opened, and it does not say who set it. So
// ultracode stays only where the person was seen picking it, in that one chat.
//
// `look` gets what the screen shows after each frame and answers "back" when the effort has to
// leave ultracode, "none" when it has to leave and the person has to hear that this start has no
// helper, "tell" when the person has to hear that it is on, or "off" when it no longer is and that
// message may still be there. `chat` is "" on the start screen, `list` says that a list or
// menu is open, and `loaded` that the messages of the chat are there, because the program takes
// over the effort of the last one only then.
export function createEffortWatch(helpersReady) {
  const born = new Set()
  let last = {}
  let onIn
  let untold = false
  let opening = true
  let isNew = false
  let pickedAt = -Infinity
  let keyAt = -Infinity
  let toldAt = -Infinity
  let noneAt = -Infinity
  return {
    // A chat was made here, by a first message or as a copy.
    created: (chat) => { born.add(chat) },
    // The person pressed the key for the effort, or picked ultracode in a list of green-code.
    picked: (time) => { pickedAt = keyAt = time },
    look({ chat, model, effort, list, loaded, time }) {
      if (last.chat !== undefined && chat !== last.chat) {
        opening = true
        isNew = false
        pickedAt = -Infinity
      }
      if (opening && born.delete(chat)) isNew = true
      // A key or a closed list from just before is no pick of what another model remembers, or of
      // what an old chat brings along with its messages.
      if (last.model !== undefined && model !== last.model) pickedAt = -Infinity
      if (opening && loaded && !isNew && chat !== "") {
        pickedAt = -Infinity
        onIn = undefined
      }
      // The program's own lists do not say what was picked. A closed one counts, unless a
      // remembered effort may have come with another model or with a chat still being opened.
      if (last.list && !list && !opening && model === last.model) pickedAt = time
      last = { chat, model, list }
      if (loaded) opening = false

      if (effort !== helperEffort) {
        onIn = undefined
        if (time - toldAt >= onMessageMs) return
        toldAt = -Infinity
        return "off"
      }
      if (helpersReady) {
        if (onIn !== chat && time - pickedAt < pickCountsMs) {
          onIn = chat
          untold = true
        }
        // A new chat goes on with what the box showed before it.
        if (onIn !== undefined && (isNew || chat === "")) onIn = chat
        if (onIn === chat) {
          // A menu covers the program's messages, so this one waits until it is closed.
          if (!untold || list) return
          untold = false
          toldAt = time
          return "tell"
        }
        if (onIn !== undefined && !loaded) return
      }
      onIn = undefined
      pickedAt = -Infinity
      // Without a helper the key only passes over ultracode, and that needs no word. An effort that
      // was remembered, or picked in a list of the program, does: the person expects it to be on.
      if (helpersReady || time - keyAt < pickCountsMs || time - noneAt < onMessageMs) return "back"
      noneAt = time
      return "none"
    },
  }
}

// The effort low was called fast before. The program still has the old word for a model in its file
// and in the messages of older chats, finds no such effort and goes on as if nothing was picked.
// `look` gets what the screen shows after each frame and answers "step" when the effort has to be
// set to low instead, or "tell" when the person has to hear why as well, which is once in a start.
// `remembered` is the program's file, `offered` what the model has, `lastEffort` reads the effort
// of the newest message the person sent in this chat. The other words are those of the watch above.
export function createRenameWatch(remembered) {
  const [before, now] = ["fast", "low"]
  const models = new Set(Object.keys(remembered ?? {}).filter((model) => remembered[model] === before))
  let seen
  let told = false
  return {
    look({ chat, model, effort, offered, list, loaded, lastEffort }) {
      // A chat that is opened puts its own effort in the place of the remembered one.
      if (chat !== seen) {
        seen = undefined
        if (!loaded) return
        seen = chat
        if (chat && lastEffort() === before) models.add(model)
        else if (chat) models.delete(model)
      }
      // From here on nothing picked is the person's own pick.
      if (effort) models.delete(model)
      // A list or menu that is open may be about to set the effort, and it covers the message.
      if (list || !models.has(model) || !offered.includes(now) || offered.includes(before)) return
      // Not forgotten before the box shows an effort: the program may read its file only after this.
      if (told) return "step"
      told = true
      return "tell"
    },
  }
}

// Says when the model in use is not one of green-code's own, once each time the person arrives
// at such a provider. `list` says that a list or menu is open, which would cover the message.
export function createHostedWatch(ours) {
  let told
  return {
    look({ providerID, list }) {
      if (!providerID || ours.includes(providerID)) {
        told = undefined
        return
      }
      if (told === providerID || list) return
      told = providerID
      return "tell"
    },
  }
}

export function lastUsage(messages) {
  if (!Array.isArray(messages)) return
  const answer = messages.findLast((message) => message.role === "assistant" && message.tokens?.output > 0)
  if (!answer) return
  const { input, output, reasoning, cache } = answer.tokens
  const tokens = input + output + reasoning + cache.read + cache.write
  return { tokens, providerID: answer.providerID, modelID: answer.modelID }
}
