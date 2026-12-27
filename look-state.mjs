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
