// Who else is using green-code, worked out from the notes the launcher writes. Kept apart
// from the drawing so it can be tested without a terminal.

const agentName = /^[a-z0-9][a-z0-9-]{0,39}$/
const noteText = /^([^\n]*)\n(run|screen|attach)\n?$/
const finishedMs = 5000
const longestName = 12

// A Map, because an agent may be named after something every object has, like "constructor".
const known = new Map([
  ["claude-code", "claude"],
  ["claude", "claude"],
  ["codex", "codex"],
  ["gemini", "gemini"],
  ["person", "you"],
  ["program", "agent"],
  // The launcher gives this name to a plain engine started by another engine. Its name stays off the screen.
  ["opencode", "agent"],
])

const isAgentName = (value) => typeof value === "string" && agentName.test(value)

export function parseNote(text) {
  const [, agent, kind] = (typeof text === "string" && text.match(noteText)) || []
  if (isAgentName(agent)) return { agent, kind }
}

export function who(agent) {
  const mark = known.get(agent)
  if (mark) return { mark, name: mark }
  return { mark: "agent", name: isAgentName(agent) ? agent.slice(0, longestName) : "agent" }
}

export function ago(ms) {
  // The clock can be set back while an agent runs, so the time may be negative.
  const seconds = Math.floor(Math.max(0, ms) / 1000) || 0
  if (seconds < 60) return `${seconds} s`
  const minutes = Math.floor(seconds / 60)
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h`
}

function isShown(note, now) {
  return Boolean(note?.alive) || Math.abs(now - note?.endedMs) < finishedMs
}

function describe(note, now, ownPid) {
  const key = String(note.pid)
  if (note.pid === ownPid) return { key, mark: "you", name: "you", state: "attached", status: "this screen" }
  const { mark, name } = who(note.agent)
  if (!note.alive) return { key, mark, name, state: "done", status: "finished" }
  const time = ago(now - note.startedMs)
  if (note.kind === "screen") return { key, mark, name, state: "attached", status: `open ${time}` }
  return { key, mark, name, state: "working", status: `running ${time}` }
}

export function entries(notes, now, ownPid) {
  if (!Array.isArray(notes)) return []
  const group = (note) => (note.pid === ownPid ? 2 : note.kind === "screen" ? 1 : 0)
  // A finished run keeps its place, so no line jumps or changes its number while it is read.
  const list = notes
    .filter((note) => isShown(note, now))
    .sort((a, b) => group(a) - group(b) || a.startedMs - b.startedMs)
    .map((note) => describe(note, now, ownPid))

  const ownKey = String(ownPid)
  // This screen comes last, but it is the one that keeps the plain "you".
  const count = new Map(list.at(-1)?.key === ownKey ? [["you", 1]] : [])
  return list.map((entry) => {
    if (entry.key === ownKey) return entry
    const number = (count.get(entry.name) ?? 0) + 1
    count.set(entry.name, number)
    return number === 1 ? entry : { ...entry, name: `${entry.name} ${number}` }
  })
}

function shortStatus(status) {
  if (status === "this screen") return ""
  // In brackets, so the time is not read as the number of a second "claude".
  return status.replace(/^(?:running|open) (.+)$/, "($1)")
}

function row(list, divider, nameOf, statusOf) {
  return list.flatMap((entry, index) => {
    const status = statusOf(entry)
    return [
      ...(index ? [{ role: "line", text: divider }] : []),
      // Two cells held open for the drawing.
      { role: "mark", text: "  ", entry },
      { role: "name", text: ` ${nameOf(entry)}`, entry },
      ...(status ? [{ role: "status", text: ` ${status}`, entry }] : []),
    ]
  })
}

const cells = (pieces) => pieces.reduce((sum, piece) => sum + piece.text.length, 0)

// The pieces of the one row form, left to right: { role, text, entry }, where role is "mark",
// "name", "status", "line" (between two agents) or "more" (how many are left out).
export function strip(list, width) {
  if (!Array.isArray(list)) return []
  const name = (entry) => entry.name
  const tightName = (entry) => entry.name.replace(" ", "")
  const namesOnly = (some) => row(some, " ", tightName, () => "")
  const forms = [
    row(list, "  │  ", name, (entry) => entry.status),
    row(list, "  │  ", name, (entry) => shortStatus(entry.status)),
    namesOnly(list),
  ]
  for (let kept = list.length - 1; kept > 0; kept--) {
    forms.push([...namesOnly(list.slice(0, kept)), { role: "more", text: ` +${list.length - kept}` }])
  }
  return forms.find((pieces) => cells(pieces) <= width) ?? []
}
