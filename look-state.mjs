// What the look shows and when, kept apart from the drawing so it can be tested without a terminal.

export const WRITE_TOOLS = ["write", "edit", "apply_patch", "multiedit", "patch"]

// The system clock can be set back while the screen is open, so elapsed time may be negative.
const wrap = (value, size) => ((value % size) + size) % size

export function totalMs(frames) {
  return frames.reduce((sum, frame) => sum + frame.ms, 0)
}

export function frameAt(frames, elapsedMs, loop = true) {
  let left = loop ? wrap(elapsedMs, totalMs(frames)) : elapsedMs
  for (const frame of frames) {
    if (left < frame.ms) return frame
    left -= frame.ms
  }
  return frames.at(-1)
}

export function runs(frame, palette) {
  return frame.rows.map((row, y) => {
    const merged = []
    for (const [x, text] of [...row].entries()) {
      const fg = palette[frame.fg[y][x]]
      const bg = palette[frame.bg[y][x]]
      const last = merged.at(-1)
      if (last && last.fg === fg && last.bg === bg) last.text += text
      else merged.push({ text, fg, bg })
    }
    return merged
  })
}

export function layout(width, height) {
  if (height < 20) return "bare"
  return width < 70 ? "narrow" : "wide"
}

export function greeting(name) {
  if (typeof name !== "string") return "Hello."
  // The name is whatever was typed at sign-in, so nothing a terminal could act on gets through.
  const clean = name.normalize("NFC").replace(/[^\p{L}\p{Nd} '-]/gu, "").trim()
  const [initial, ...rest] = [...clean].slice(0, 20)
  if (!initial) return "Hello."
  return `Hello, ${(initial.toUpperCase() + rest.join("")).trimEnd()}.`
}

export function remarkAt(remarks, elapsedMs, everyMs = 8000) {
  if (!Array.isArray(remarks) || remarks.length === 0) return ""
  return remarks[wrap(Math.floor(elapsedMs / everyMs), remarks.length)]
}

export function shortPath(path, home, max) {
  if (typeof path !== "string" || max < 1) return ""
  const base = typeof home === "string" ? home.replace(/\/+$/, "") : ""
  const inside = base && (path === base || path.startsWith(base + "/"))
  const letters = [...(inside ? "~" + path.slice(base.length) : path)]
  if (letters.length <= max) return letters.join("")
  const head = Math.ceil((max - 1) / 2)
  const tail = max - 1 - head
  return [...letters.slice(0, head), "…", ...letters.slice(letters.length - tail)].join("")
}

export function faceState(state, sessionID, finishedAt, now) {
  if (!sessionID) return "idle"
  try {
    // A chat that has not run since the screen opened has no status at all.
    const status = state.session.status(sessionID)?.type
    const message = state.session.messages(sessionID).findLast((entry) => entry.role === "assistant")
    const tools = message ? state.part(message.id).filter((part) => part.type === "tool") : []

    if (status === "busy" || status === "retry") {
      const writing = tools.some(
        (part) => WRITE_TOOLS.includes(part.tool) && ["pending", "running"].includes(part.state.status),
      )
      return writing ? "writing" : "thinking"
    }
    // Stopping an answer with Esc is recorded as an error, on the answer and on the tool it
    // cut off, but it is the person's own choice: no error face, and no "done" either.
    if (message?.error?.name === "MessageAbortedError") return "idle"
    if (message?.error || tools.at(-1)?.state.status === "error") return "error"
    if (typeof finishedAt === "number" && now - finishedAt < 6000) return "done"
    return "idle"
  } catch {
    // The face is decoration: a shape a newer version changed must not take the screen down.
    return "idle"
  }
}

// The theme identifiers are also the names of the shipped theme files.
export const looks = [
  { id: "phosphor", title: "PHOSPHOR", mascot: "bold", description: "Green on black with Bold Buddy",
    scale: "000000 06160C 092A16 0B4623 106434 118947 16AE59 1CD569 28F778 5EFF93 99FFB4 D9FFE8" },
  { id: "matrix-green", title: "Matrix", mascot: "buddy", description: "Green character rain with Buddy",
    scale: "010603 021408 052610 084717 056520 048223 0DA633 19C746 26EE47 62FF5D A5FF92 E3FFCF" },
  { id: "blade-amber", title: "Blade Runner Amber", mascot: "visor", description: "Amber scan lines with Visor",
    scale: "100903 1C0C02 371703 4F1F04 752902 99360A D34D0F EE7413 FF9C1C FFC242 FFE681 FFF4CA" },
  { id: "cyberpunk-neon", title: "Cyberpunk Neon", mascot: "core", description: "Cyan and magenta with Core",
    scale: "08061B 120C29 25104F 481680 6E20AA AC27CA F139CA FF71CE 747BFF 459EFF 4CF7FF DDFFFF" },
]

export const mascotChoices = { "Theme default": "auto", "Bold Buddy": "bold", Buddy: "buddy", Visor: "visor", Core: "core" }

export function lookFor(theme) {
  return looks.find((look) => look.id === theme)
}

export function mascotFor(theme, choice) {
  return looks.find((look) => look.mascot === choice)?.mascot ?? lookFor(theme)?.mascot ?? "bold"
}

// Keep the greeting legible. Very wide screens also have room for the wordmark.
export function brainWidth(width, height) {
  const left = width >= 150 ? 90 : 60
  const room = Math.min(width - left - 6, 3 * (height - 16), 90)
  return room < 30 ? 0 : 6 * Math.floor(room / 6)
}

// Two brightness samples per cell. Never draw characters from the data file.
export function brainRows(samples, style, mode, tick) {
  const height = samples.length / 2
  const width = samples[0].length
  const scan = tick % (height + 10) - 2
  const rain = "01+-:/=#01AEF<>?10"
  const ascii = " .:i+*=xoO#@"
  const rows = []
  for (let y = 0; y < height; y++) {
    const row = []
    for (let x = 0; x < width; x++) {
      let a = parseInt(samples[2*y][x], 16)
      let b = parseInt(samples[2*y+1][x], 16)
      let text = " ", fg = 0, bg = 0
      if (a || b) {
        if (y === scan) {
          a = Math.min(a + 2, 11)
          b = Math.min(b + 2, 11)
        }
        fg = Math.max(a, b)
        if (mode === "ascii") {
          const level = Math.floor((fg + a + b) / 3)
          text = ascii[level]
          fg = Math.min(11, level + 3)
        } else {
          text = a === b ? "█" : a > b ? "▀" : "▄"
          bg = Math.min(a, b)
        }
      } else if (style === "matrix-green" && x % 2) {
        const head = (Math.floor(tick * (3 + x % 5) / 5) + x*x*5 + 13*x) % (height + 10)
        if (head >= y && head - y < 9) {
          text = rain[(x*7 + y*y + Math.floor(tick/3)) % rain.length]
          fg = head === y ? 7 : 4 - Math.floor((head-y)/3)
        }
      } else if (style === "blade-amber" && (y % 2 || y === scan)) {
        text = y === scan ? "━" : "─"
        fg = y === scan ? 6 : 2
      } else if (style === "cyberpunk-neon" && y % 3 === 2) {
        const pulse = (tick * 2 + y*7) % width
        fg = x >= pulse && x < pulse + 3 ? 6 : 3
        text = "─"
      }
      const last = row.at(-1)
      if (last && last.fg === fg && last.bg === bg) last.text += text
      else row.push({ text, fg, bg })
    }
    rows.push(row)
  }
  return rows
}

// The typing area. The program's own box does the typing, and what it wrote in its rows is read
// back as plain text and drawn again around the cable.

// The row under the words: the agent, then the model and its provider after a dot, then the
// effort after another dot. Words between the agent and the first dot are notes, such as
// "auto" while permissions are approved without asking.
export function statusParts(labels) {
  const words = labels.filter((word) => typeof word === "string" && word)
  const dot = words.indexOf("·")
  const head = dot < 0 ? words : words.slice(0, dot)
  const rest = dot < 0 ? [] : words.slice(dot + 1)
  const second = rest.indexOf("·")
  const named = second < 0 ? rest : rest.slice(0, second)
  return {
    agent: head[0] ?? "",
    notes: head.slice(1),
    model: named[0],
    provider: named[1],
    effort: second < 0 ? undefined : rest[second + 1],
  }
}

// The longer one first: both end in the same word.
const hintLabels = ["again to interrupt", "interrupt", "agents", "commands", "exit shell mode"]

// A hint of the program is a key and what it does: "ctrl+p commands". Anything else it writes
// in that row, such as how full the context is, has no key.
export function hintParts(text) {
  for (const label of hintLabels) {
    if (text.length > label.length + 1 && text.endsWith(" " + label)) {
      return { key: text.slice(0, -label.length - 1), label }
    }
  }
  return { label: text }
}

// A key sits on a small plate with a blank on each side, and two blanks part the hints.
function hintCells(parts, measure) {
  return parts.reduce((sum, part) => sum + measure(part.label) + (part.key ? measure(part.key) + 2 : 0), 0) +
    2 * Math.max(parts.length - 1, 0)
}

// What the row of keys shows in the room it has. Left of it is the key that stops a running
// answer, or else the key for the agents, and right of it the key for the commands. What does
// not fit goes in this order: the folder and other plain words on the left, which are cut
// first, then the plain words on the right, then the key for the agents.
export function hintLine(left, right, room, measure = (text) => [...text].length) {
  let start = left.map(hintParts)
  let end = right.map(hintParts)
  if (!start.some((part) => part.key)) {
    const agents = end.find((part) => part.label === "agents")
    if (agents) {
      end = end.filter((part) => part !== agents)
      start = [agents, ...start]
    }
  }
  const over = () => hintCells(start, measure) + hintCells(end, measure) + (start.length && end.length ? 2 : 0) - room
  const plain = (part) => !part.key
  while (over() > 0 && start.some(plain)) {
    const at = start.findLastIndex(plain)
    const letters = [...start[at].label]
    let keep = letters.length
    // A letter may take two cells, so it is tried one letter shorter each time. Less than a
    // few letters of a folder say nothing.
    while (over() > 0 && --keep >= 6) start = start.with(at, { label: letters.slice(0, keep).join("") + "…" })
    if (over() > 0) start = start.toSpliced(at, 1)
  }
  while (over() > 0 && end.some(plain)) end = end.filter((part) => part !== end.findLast(plain))
  if (over() > 0) {
    start = start.filter((part) => part.label !== "agents")
    end = end.filter((part) => part.label !== "agents")
  }
  return { left: start, right: end }
}

// ---- The status line: one row of facts about the chat under the typing area ----

// A short answer says little about the speed. The engine stamps the first and the last word a
// few tenths of a second off, more so in a chat's first answer, and over one second of writing
// that is a third of the figure.
const realAnswer = 100
const realSeconds = 3

const written = (message) => (message.tokens?.output ?? 0) + (message.tokens?.reasoning ?? 0)

// How fast the model wrote, in tokens a second: its newest answer that took three seconds or
// more to write, thinking included, over the time from its first word to its last. The engine
// stamps each run of thoughts and of words with its start and its end, and a call of a tool is
// written by the time the tool starts to run. Waiting for the first word and the run of a tool
// are not writing. Checked against a stand-in that streams at a known rate: within one in a
// hundred for four and for ten seconds of writing.
export function speedOf(messages, parts) {
  for (let at = messages.length - 1; at >= 0; at--) {
    const message = messages[at]
    if (message.role !== "assistant" || written(message) < realAnswer) continue
    let start = Infinity
    let end = -Infinity
    let tool = Infinity
    for (const part of parts(message.id) ?? []) {
      if (part.type === "text" || part.type === "reasoning") {
        if (typeof part.time?.start === "number") start = Math.min(start, part.time.start)
        if (typeof part.time?.end === "number") end = Math.max(end, part.time.end)
      } else if (part.type === "tool" && typeof part.state?.time?.start === "number") {
        tool = Math.min(tool, part.state.time.start)
      }
    }
    if (tool !== Infinity) end = Math.max(end, tool)
    const seconds = (end - start) / 1000
    // An answer still on its way has no end yet, and the one before it still counts.
    if (seconds >= realSeconds) return written(message) / seconds
  }
}

// Every token the model wrote in this chat, thinking included.
export function writtenOf(messages) {
  let sum = 0
  for (const message of messages) if (message.role === "assistant") sum += written(message)
  return sum
}

// How full the model's window is, in whole hundredths: what the newest answer was given and
// wrote, against the window of the model that gave it. `windowOf` answers a model's window.
export function windowShare(messages, windowOf) {
  for (let at = messages.length - 1; at >= 0; at--) {
    const message = messages[at]
    if (message.role !== "assistant" || !(message.tokens?.output > 0)) continue
    const { input = 0, output = 0, reasoning = 0, cache } = message.tokens
    const window = windowOf(message.providerID, message.modelID)
    if (!(window > 0)) return
    return Math.round(((input + output + reasoning + (cache?.read ?? 0) + (cache?.write ?? 0)) / window) * 100)
  }
}

// 950, 3.2K, 128K, 1.2M: a count in at most four signs.
export function shortCount(count) {
  if (count < 1000) return String(Math.round(count))
  const [size, unit] = count < 999500 ? [count / 1000, "K"] : [count / 1000000, "M"]
  return (size < 99.95 ? size.toFixed(1).replace(/\.0$/, "") : String(Math.round(size))) + unit
}

export function clockText(date) {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`
}

// What "git status --porcelain" prints is one line for each file that differs.
export const gitDirty = (porcelain) => porcelain.trim() !== ""

export const gitEveryMs = 10000
const gitSlowestMs = 600000

// How long to wait before git is asked again. A folder that is slow to read, a large project or
// one on another system's drive, is read for a twentieth of the time at most. One that ran into
// the time limit is asked half as often after each such time, up to once in ten minutes.
export function gitWait(before, tookMs, timedOut) {
  if (timedOut) return Math.min(Math.max(before, gitEveryMs) * 2, gitSlowestMs)
  return Math.min(Math.max(gitEveryMs, tookMs * 20), gitSlowestMs)
}

// With the status line under it, the row of the keys would say two things a second time: the
// folder, which the engine shows there when it has nothing else to say, and how full the window
// is, which it shows in the place of the key for the agents. Both go, and that key comes back,
// in the words it was last seen with.
export function withoutDoubles(left, right, agents) {
  const folder = /^[~/]\S*$/
  const window = /^\d[\d.,]*[KM]? \(\d+%\)$/
  const kept = right.filter((text) => !window.test(text.trim()))
  const back = agents && kept.length < right.length && !kept.some((text) => text.endsWith(" agents")) ? [agents] : []
  return { left: left.filter((text) => !folder.test(text.trim())), right: [...back, ...kept] }
}

// The row, left to right: what the request is doing, how full the window is, the speed, the
// tokens written, the branch, the time, the folder. Agent, model and effort are not in it: the
// row above has them. Each part is a list of [text, tone] pairs, and the tones are "bright",
// "plain" and "muted". What does not fit goes in this order: the folder, the time, the branch,
// the tokens written, the speed. The window and the activity stay, and the activity is cut.
export function statusLine(facts, room, measure = (text) => [...text].length) {
  const { activity, share, speed, tokens, branch, dirty, time, folder } = facts
  const parts = []
  if (activity) parts.push({ key: "activity", text: [[activity, "bright"]] })
  if (share !== undefined) parts.push({ key: "window", text: [["ctx ", "muted"], [`${share}%`, "plain"]] })
  if (speed !== undefined) parts.push({ key: "speed", text: [[String(Math.round(speed)), "plain"], [" tok/s", "muted"]] })
  if (tokens > 0) parts.push({ key: "tokens", text: [[shortCount(tokens), "plain"], [" out", "muted"]] })
  if (branch) parts.push({ key: "branch", text: [[branch, "plain"], ...(dirty === undefined ? [] : [[dirty ? " ●" : " ✓", dirty ? "bright" : "muted"]])] })
  if (time) parts.push({ key: "time", text: [[time, "muted"]] })
  if (folder) parts.push({ key: "folder", text: [[folder, "muted"]] })
  const wide = (part) => part.text.reduce((sum, [text]) => sum + measure(text), 0)
  const all = () => parts.reduce((sum, part) => sum + wide(part), 0) + 3 * Math.max(0, parts.length - 1)
  for (const key of ["folder", "time", "branch", "tokens", "speed"]) {
    if (all() <= room) break
    const at = parts.findIndex((part) => part.key === key)
    if (at >= 0) parts.splice(at, 1)
  }
  const first = parts[0]
  if (all() > room && first?.key === "activity") {
    const letters = [...first.text[0][0]]
    const rest = all() - wide(first)
    while (letters.length > 1 && measure(letters.join("")) + 1 + rest > room) letters.pop()
    first.text = [[letters.join("").trimEnd() + "…", "bright"]]
  }
  return parts
}


// The signal on the cable while the model works: a few cells that run to its end and start
// again from the left. `skip` says how many of them are still off the cable at its start.
export function signalAt(step, width, size = 5) {
  if (width < 1) return { from: 0, cells: 0, skip: 0 }
  const start = wrap(step, width + size) - size
  const from = Math.max(start, 0)
  return { from, cells: Math.max(Math.min(start + size, width) - from, 0), skip: from - start }
}

// The program wraps each example in words of its own: Ask anything… "example". Only the
// example is shown. A text built another way is left as it is.
export function plainPlaceholder(text) {
  const match = typeof text === "string" ? /^[^"]*… "(.*)"$/s.exec(text) : null
  return match ? match[1] : text
}

// What the program prints when a chat is closed: its own name in big letters, the chat's title
// and its own command for opening the chat again. The same two lines come out here with the
// command of this product. Every other text is passed on as it is.
export function ownGoodbye(text, command) {
  if (typeof text !== "string" || !text.includes("opencode -s ")) return text
  const rows = text.replace(/\x1b\[[0-9;]*m/g, "").split("\n")
  const id = rows.map((row) => /^\s*Continue\s+opencode -s (ses_\w+)\s*$/.exec(row)?.[1]).find(Boolean)
  if (!id) return text
  const said = rows.map((row) => /^\s*Session\s+(.*\S)\s*$/.exec(row)?.[1]).find(Boolean) ?? ""
  // The model writes the title, and a terminal acts on some of the characters it could put in.
  // Until the model has named a chat, its title is a made up one with a date, which says nothing.
  const clean = said.replace(/[\p{Cc}\p{Cf}]/gu, "").trim()
  const title = /^(New|Child) session - \d{4}-/.test(clean) ? "" : clean
  const label = (word) => `\x1b[90m${word.padEnd(10, " ")}\x1b[0m`
  const lines = [
    "",
    ...(title ? [`  ${label("Session")}\x1b[1m${title}\x1b[0m`] : []),
    `  ${label("Continue")}\x1b[1m${command} -s ${id}\x1b[0m`,
  ]
  // The empty lines at the end stay as the program wrote them.
  return lines.join("\n") + /\n*$/.exec(text)[0]
}

// The themes this version of the engine brings along. A plugin is not told their names, only
// whether a name exists, so they are kept here and asked about one by one.
export const engineThemes = [
  "aura", "ayu", "carbonfox", "catppuccin", "catppuccin-frappe", "catppuccin-macchiato", "cobalt2", "cursor", "dracula",
  "everforest", "flexoki", "github", "gruvbox", "kanagawa", "lucent-orng", "material", "matrix", "mercury", "monokai",
  "nightowl", "nord", "one-dark", "opencode", "orng", "osaka-jade", "palenight", "rosepine", "solarized", "synthwave84",
  "system", "tokyonight", "vercel", "vesper", "zenburn",
]

// The engine's own theme carries the engine's name. It is shown as "standard" everywhere.
export function themeTitle(name) {
  return name === "opencode" ? "standard" : name
}

// The list of themes to pick from: the engine's, the looks and the files a person added, each
// once, only those that exist, in the order of their shown names.
export function themeChoices(names, has) {
  const seen = new Set()
  return names
    .filter((name) => typeof name === "string" && name !== "" && !seen.has(name) && seen.add(name) && has(name))
    .map((name) => ({ value: name, title: themeTitle(name) }))
    .sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base" }))
}

// The theme to show while a person types in the list: the first whose shown name holds the words.
export function themeFor(choices, query) {
  const words = String(query ?? "").trim().toLowerCase()
  return words ? choices.find((choice) => choice.title.toLowerCase().includes(words))?.value : undefined
}

// What a running request is doing: one phase, since when, and the tool it is about.
//
//   waiting    nothing came back from the model yet
//   thinking   the model's thoughts come in
//   writing    its words come in
//   preparing  it writes the call of a tool, which for a long file takes a while
//   command    a tool runs
//   between    a tool is done and the model is asked again
//
// The engine opens an empty answer before it sends a request, and an answer gets its first part
// only with the first words from the server. After each round of tools it opens a new answer.

function toolTitle(part) {
  const words = [part.tool, part.state.title].filter(Boolean).join(": ")
  // The model writes the title, and a terminal acts on some of the characters it could put in.
  const letters = [...words.replace(/\s+/g, " ").replace(/[\p{Cc}\p{Cf}]/gu, "").trim()]
  return letters.length > 40 ? letters.slice(0, 39).join("") + "…" : letters.join("")
}

// `parts` gives the parts of a message by its id. `before` is what this function answered last:
// a phase the engine gives no time for began when it was first seen.
export function activityOf({ busy, messages, parts, now, before }) {
  if (!busy) return undefined
  const doing = (phase, since, id, detail) => ({
    phase,
    since: since ?? (before?.phase === phase && before.id === id ? before.since : now),
    detail,
    id,
  })
  try {
    const shown = (message) => parts(message.id).filter((part) => ["reasoning", "text", "tool"].includes(part.type))
    const lastEnd = (list) => list.map((part) => part.time?.end ?? part.state?.time?.end).filter(Boolean).sort((a, b) => a - b).at(-1)
    const at = messages.findLastIndex((message) => message.role === "assistant")
    const answer = messages[at]
    const newest = messages.at(-1)
    if (!answer) return doing("waiting", newest?.time.created, newest?.id)
    // A message sent while an answer still runs waits its turn, and the answer goes on.
    if (newest !== answer && (answer.time.completed || answer.error)) {
      return doing("waiting", Math.max(newest.time.created, answer.time.completed ?? 0), newest.id)
    }

    const list = shown(answer)
    const last = list.at(-1)
    if (!last) {
      const earlier = messages[at - 1]
      if (earlier?.role !== "assistant") return doing("waiting", answer.time.created, answer.id)
      return doing("between", lastEnd(shown(earlier)) ?? answer.time.created, answer.id)
    }
    const words = () => doing(last.type === "text" ? "writing" : "thinking", last.time?.start, last.id)
    if (last.type !== "tool" && !last.time?.end) return words()
    // Of several tools at once the first one still running counts, so the time does not jump
    // back with each new one. A text in front of a tool stays open until the whole answer is in.
    const running = list.find((part) => part.state?.status === "running")
    if (running) return doing("command", running.state.time?.start, running.id, toolTitle(running))
    const pending = list.findLast((part) => part.state?.status === "pending")
    if (pending) return doing("preparing", undefined, pending.id, toolTitle(pending))
    // The last words end a moment before the chat is idle. Nothing is waited for then, and
    // once the answer is closed nothing is written either, however long the engine tidies up.
    if (last.type !== "tool") return answer.time.completed ? undefined : words()
    return doing("between", lastEnd(list), answer.id)
  } catch {
    // The line is decoration too: a shape a newer version changed must not take the screen down.
    return undefined
  }
}

export function activityText(activity, now) {
  if (!activity) return ""
  const { phase, since, detail } = activity
  // Words that come in are seen on the screen, so they need no clock.
  if (phase === "writing") return "writing"
  const tool = detail || "a command"
  const words = { thinking: "thinking", preparing: `preparing ${tool}`, command: `running ${tool}` }[phase] ?? "waiting for the model"
  const seconds = Math.floor((now - since) / 1000)
  if (!(seconds >= 2)) return words
  if (seconds < 60) return `${words} · ${seconds} s`
  return `${words} · ${Math.floor(seconds / 60)} m ${String(seconds % 60).padStart(2, "0")} s`
}
