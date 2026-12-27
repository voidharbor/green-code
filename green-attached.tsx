/** @jsxImportSource @opentui/solid */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import type { TuiPluginApi, TuiPluginModule } from "@opencode-ai/plugin/tui"
import { useTerminalDimensions } from "@opentui/solid"
import { createEffect, createMemo, createRoot, createSignal, Index, onCleanup, Show } from "solid-js"
import { entries, parseNote, strip } from "./attached-state.mjs"

type Mark = { symbol: string; color: string }
type Marks = Record<string, Mark>
type Note = { pid: number; agent: string; kind: string; startedMs: number; alive: boolean; endedMs?: number }
type Entry = { key: string; mark: string; name: string; status: string }
type Piece = { role: "mark" | "name" | "status" | "line" | "more"; text: string; entry?: Entry }

const lookMs = 2000
const forgetMs = 10_000
const largestNote = 64
const hasProc = existsSync("/proc/self/cmdline")

// A badge occupies exactly two ordinary terminal cells. No font-specific icons.
function readMarks(): Marks | undefined {
  try {
    const marks = JSON.parse(readFileSync(new URL("./agents.json", import.meta.url), "utf8"))
    for (const key of ["claude", "codex", "gemini", "you", "agent"]) {
      const mark = marks[key]
      if (typeof mark?.symbol !== "string" || !/^[ -~]{2}$/.test(mark.symbol) || !mark.symbol.trim()) return
      if (typeof mark.color !== "string" || !/^#[0-9a-f]{6}$/i.test(mark.color)) return
    }
    return marks
  } catch {}
}

// The /config menu can switch the list off, and give every agent the same green.
const wanted = (api: TuiPluginApi) => api.kv.get("green_code_attached", true)

function painted(api: TuiPluginApi, mark: Mark): Mark {
  if (api.kv.get("green_code_agent_colours", "coded") !== "green") return mark
  return { ...mark, color: "#28FF78" }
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

// The label and its badge share a row, even in terminals with gaps between lines.
function Badge(props: { mark: Mark; small?: boolean }) {
  return (
    <text fg="#000000" bg={props.mark.color} wrapMode="none">
      {props.small ? props.mark.symbol : " " + props.mark.symbol + " "}
    </text>
  )
}

function Section(props: { api: TuiPluginApi; marks: Marks; list: Entry[] }) {
  const theme = () => props.api.theme.current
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
            <Badge mark={mark()} />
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

function Strip(props: { api: TuiPluginApi; marks: Marks; list: Entry[]; width: number }) {
  const theme = () => props.api.theme.current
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
          {(entry) => <Badge mark={markOf(piece())} small />}
        </Show>
      )}</Index>
    </box>
  )
}

function AgentStrip(props: { api: TuiPluginApi; marks: Marks; list: Entry[] }) {
  const size = useTerminalDimensions()
  // Home has no sidebar. In chats, the sidebar docks above 120 columns.
  const shown = () => props.list.length > 0 && (
    (props.api.route.current.name === "home" && size().height >= 26) ||
    (props.api.route.current.name === "session" && size().width <= 120 && size().height >= 12)
  )
  return (
    <Show when={shown()}>
      <Strip api={props.api} marks={props.marks} list={props.list} width={size().width} />
    </Show>
  )
}

export default {
  id: "green-code-attached",
  async tui(api) {
    const marks = readMarks()
    if (!marks) return
    const list = createRoot((dispose) => {
      api.lifecycle.onDispose(dispose)
      return watchNotes(api)
    })
    api.slots.register({
      order: -200,
      slots: {
        sidebar_content() {
          return <Show when={list().length > 0}><Section api={api} marks={marks} list={list()} /></Show>
        },
        app_bottom() {
          return <AgentStrip api={api} marks={marks} list={list()} />
        },
      },
    })
  },
} satisfies TuiPluginModule
