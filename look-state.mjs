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
