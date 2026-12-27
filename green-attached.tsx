/** @jsxImportSource @opentui/solid */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import type { TuiPluginApi, TuiPluginModule } from "@opencode-ai/plugin/tui"
import { useTerminalDimensions } from "@opentui/solid"
import { createEffect, createMemo, createRoot, createSignal, Index, onCleanup, Show } from "solid-js"
import { entries, parseNote, strip } from "./attached-state.mjs"
import { frameAt, runs } from "./look-state.mjs"

type Frame = { ms: number; rows: string[]; fg: string[]; bg: string[] }
type State = "working" | "attached" | "done"
type Drawings = Record<State, Frame[]>
type Mark = { color: string; green: string; palette: Record<string, string>; panel: Drawings; strip: Drawings }
type Marks = Record<string, Mark>
type Note = { pid: number; agent: string; kind: string; startedMs: number; alive: boolean; endedMs?: number }
type Entry = { key: string; mark: string; name: string; state: State; status: string }
type Piece = { role: "mark" | "name" | "status" | "line" | "more"; text: string; entry?: Entry }

const lookMs = 2000
const frameMs = 160
const restMs = 120_000
const forgetMs = 10_000
const largestNote = 64
const hasProc = existsSync("/proc/self/cmdline")

function goodFrames(frames: any) {
  return Array.isArray(frames) && frames.length > 0 && frames.every((frame) =>
    frame.ms > 0 && frame.rows.length > 0 && frame.rows.every((row: string, y: number) =>
      typeof row === "string" && frame.fg[y].length === row.length && frame.bg[y].length === row.length))
}

// Without a usable file nothing is drawn, and the rest of the screen works as before.
function readMarks(): Marks | undefined {
  try {
    const art = JSON.parse(readFileSync(new URL("./agents.json", import.meta.url), "utf8"))
    if (!Object.values(art.palette).every((color) => /^#[0-9a-f]{6}$/i.test(String(color)))) return
    const marks = ["claude", "codex", "gemini", "you", "agent"].map((name): [string, Mark] => {
      const color = art.palette[art.accents[name]]
      const { panel, strip } = art.marks[name]
      const all = [panel, strip].flatMap(({ states }) => [states.working, states.attached, states.done])
      if (!color || !art.palette.p || !all.every(goodFrames)) throw new Error(`bad mark: ${name}`)
      // "A" is this agent's own colour and "." the surface behind the mark.
      const palette = { ...art.palette, A: color, ".": "transparent" }
      return [name, { color, green: art.palette.p, palette, panel: panel.states, strip: strip.states }]
    })
    return Object.fromEntries(marks)
  } catch {}
}

// The /config menu can switch the list off, and give every agent the same green.
const wanted = (api: TuiPluginApi) => api.kv.get("green_code_attached", true)

function painted(api: TuiPluginApi, mark: Mark): Mark {
  if (api.kv.get("green_code_agent_colours", "coded") !== "green") return mark
  return { ...mark, color: mark.green, palette: { ...mark.palette, A: mark.green } }
}

function notesFolder() {
  const settings = process.env.XDG_CONFIG_HOME || join(homedir(), ".config")
  return process.env.GREEN_CODE_ATTACHED || join(settings, "green-code", "attached")
}

// The number alone is not enough: the computer gives the number of an ended run to another
// program later, and an ended run keeps its number until whoever started it has noticed.
function engineRuns(pid: number) {
  try {
    process.kill(pid, 0)
  } catch (error: any) {
    // Alive, but it belongs to someone else.
    if (error?.code !== "EPERM") return false
  }
  if (!hasProc) return true
  try {
    return readFileSync(`/proc/${pid}/cmdline`, "utf8").includes("opencode")
  } catch {
    return false
  }
}

function readNote(folder: string, pid: number): Note | undefined {
  try {
    const path = join(folder, String(pid))
    const file = statSync(path)
    if (!file.isFile() || file.size > largestNote) return
    const note = parseNote(readFileSync(path, "utf8"))
    return note && { pid, ...note, startedMs: file.mtimeMs, alive: true }
  } catch {}
}

function noteNumbers(folder: string) {
  try {
    return readdirSync(folder).filter((name) => /^[1-9]\d{0,9}$/.test(name)).map(Number)
  } catch {
    return []
  }
}

// Looks once at who is there. What was seen before is kept, because only that tells a run that
// ended just now from an old note.
function look(folder: string, seen: Map<number, Note>) {
  for (const pid of noteNumbers(folder)) {
    const note = engineRuns(pid) && readNote(folder, pid)
    if (note) seen.set(pid, note)
  }
  const now = Date.now()
  for (const [pid, note] of seen) {
    if (note.alive && !engineRuns(pid)) seen.set(pid, { ...note, alive: false, endedMs: now })
    if (!note.alive && Math.abs(now - note.endedMs!) > forgetMs) seen.delete(pid)
  }
  return entries([...seen.values()], now, process.pid) as Entry[]
}

function watchNotes(api: TuiPluginApi) {
  const folder = notesFolder()
  const seen = new Map<number, Note>()
  const [list, setList] = createSignal<Entry[]>([], {
    // Most looks find nothing new, and then nothing has to be drawn.
    equals: (a, b) => JSON.stringify(a) === JSON.stringify(b),
  })
  const update = () => {
    const found = look(folder, seen)
    // Alone with this screen there is nobody to show.
    setList(found.some((entry) => entry.key !== String(process.pid)) ? found : [])
  }
  createEffect(() => {
    if (!wanted(api)) {
      setList([])
      return
    }
    update()
    const timer = setInterval(update, lookMs)
    onCleanup(() => clearInterval(timer))
  })
  return list
}

// Three moving marks take about 14% of one processor core, and an agent may work for hours.
// So after two minutes without a key they hold still, like the other drawings, until the next.
function watchKeys(api: TuiPluginApi) {
  const [resting, setResting] = createSignal(false)
  let timer: ReturnType<typeof setTimeout>
  const stir = () => {
    clearTimeout(timer)
    timer = setTimeout(() => setResting(true), restMs)
    setResting(false)
  }
  stir()
  onCleanup(api.keymap.intercept("key", stir))
  onCleanup(() => clearTimeout(timer))
  return resting
}

function createState(api: TuiPluginApi) {
  const list = watchNotes(api)
  const resting = watchKeys(api)
  // The mark of an agent that only has its screen open is a single drawing.
  const moving = createMemo(() => !resting() && api.kv.get("animations_enabled", true) &&
    list().some((entry) => entry.state !== "attached"))
  return { list, moving }
}

// One clock for all marks, because each wake up costs the same however many of them move.
function createClock(moving: () => boolean) {
  const [elapsed, setElapsed] = createSignal(0)
  createEffect(() => {
    if (!moving()) return
    const timer = setInterval(() => setElapsed((before) => before + frameMs), frameMs)
    onCleanup(() => clearInterval(timer))
  })
  return elapsed
}

function Drawing(props: { frames: Frame[]; palette: Record<string, string>; elapsed: number }) {
  const frame = createMemo(() => frameAt(props.frames, props.elapsed))
  const rows = createMemo(() => runs(frame(), props.palette))
  return (
    <box flexShrink={0} flexDirection="column">
      <Index each={rows()}>{(row) => (
        <box flexDirection="row" height={1}>
          <Index each={row()}>{(run) => (
            <text fg={run().fg} bg={run().bg} wrapMode="none">{run().text}</text>
          )}</Index>
        </box>
      )}</Index>
    </box>
  )
}

function Section(props: { api: TuiPluginApi; marks: Marks; list: Entry[]; moving: boolean }) {
  const theme = () => props.api.theme.current
  const elapsed = createClock(() => props.moving)
  return (
    <box flexShrink={0} flexDirection="column" gap={1}>
      <box flexDirection="row" height={1}>
        <text fg={theme().text}><b>Attached</b></text>
        <text fg={theme().primary}>{` ${props.list.length}`}</text>
      </box>
      <Index each={props.list}>{(entry) => {
        const mark = createMemo(() => painted(props.api, props.marks[entry().mark]))
        return (
          <box flexShrink={0} flexDirection="row" gap={2} height={2}>
            <Drawing frames={mark().panel[entry().state]} palette={mark().palette} elapsed={elapsed()} />
            <box flexDirection="column">
              <text fg={mark().color} wrapMode="none"><b>{entry().name}</b></text>
              <text fg={theme().textMuted} wrapMode="none">{entry().status}</text>
            </box>
          </box>
        )
      }}</Index>
    </box>
  )
}

function Strip(props: { api: TuiPluginApi; marks: Marks; list: Entry[]; moving: boolean; width: number }) {
  const theme = () => props.api.theme.current
  const elapsed = createClock(() => props.moving)
  const pieces = createMemo(() => strip(props.list, props.width - 4) as Piece[])
  const markOf = (piece: Piece) => painted(props.api, props.marks[piece.entry?.mark ?? "agent"])
  const color = (piece: Piece) => {
    if (piece.role === "name") return markOf(piece).color
    return piece.role === "line" ? theme().border : theme().textMuted
  }
  return (
    <box flexShrink={0} flexDirection="row" height={1} paddingX={2} backgroundColor={theme().backgroundElement}>
      <Index each={pieces()}>{(piece) => (
        <Show when={piece().role === "mark" && piece().entry} fallback={
          <text fg={color(piece())} wrapMode="none">
            <Show when={piece().role === "name"} fallback={piece().text}><b>{piece().text}</b></Show>
          </text>
        }>
          {(entry) => <Drawing frames={markOf(piece()).strip[entry().state]} palette={markOf(piece()).palette} elapsed={elapsed()} />}
        </Show>
      )}</Index>
    </box>
  )
}

function NarrowStrip(props: { api: TuiPluginApi; marks: Marks; list: Entry[]; moving: boolean }) {
  const size = useTerminalDimensions()
  // OpenCode docks its sidebar only above 120 columns. A very short screen has no row to spare.
  const shown = () => props.list.length > 0 && props.api.route.current.name === "session" &&
    size().width <= 120 && size().height >= 12
  return (
    <Show when={shown()}>
      <Strip api={props.api} marks={props.marks} list={props.list} moving={props.moving} width={size().width} />
    </Show>
  )
}

export default {
  id: "green-code-attached",
  async tui(api) {
    const marks = readMarks()
    if (!marks) return
    const { list, moving } = createRoot((dispose) => {
      api.lifecycle.onDispose(dispose)
      return createState(api)
    })
    api.slots.register({
      order: -200,
      slots: {
        sidebar_content() {
          return <Show when={list().length > 0}><Section api={api} marks={marks} list={list()} moving={moving()} /></Show>
        },
        app_bottom() {
          return <NarrowStrip api={api} marks={marks} list={list()} moving={moving()} />
        },
      },
    })
  },
} satisfies TuiPluginModule
