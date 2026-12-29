/** @jsxImportSource @opentui/solid */
import { execFile } from "node:child_process"
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import type { TuiPluginApi, TuiPluginModule } from "@opencode-ai/plugin/tui"
import { RGBA, StyledText, type TextRenderable } from "@opentui/core"
import { useTerminalDimensions } from "@opentui/solid"
import { createEffect, createMemo, createRoot, createSignal, For, Index, onCleanup, onMount, Show, untrack } from "solid-js"
import { activityOf, activityText, brainRows, brainWidth, clockText, engineThemes, faceState, frameAt, gitDirty, gitEveryMs, gitWait, greeting, hintLine, layout, lookFor, looks, mascotFor, ownGoodbye, plainPlaceholder, remarkAt, runs, shortPath, signalAt, speedOf, statusLine, statusParts, themeChoices, themeFor, totalMs, windowShare, withoutDoubles, writtenOf } from "./look-state.mjs"

type Frame = { ms: number; rows: string[]; fg: string[]; bg: string[] }
type Art = {
  palette: Record<string, string>
  big: { cols: number; states: { wake: Frame[]; idle: Frame[] } }
  phone: { cols: number; states: { idle: Frame[] } }
  face: { cols: number; states: Record<string, Frame[]> }
  remarks: string[]
}
type Model = { name: string; provider?: string }
type Offer = { name: string; providerID: string; providerName: string }

const product = "green-code"
const shortestFrameMs = 125
const remarkMs = 8000
const doneMs = 6000
const restMs = 120_000
// The launcher sets this for local and signed-in starts. Only the screen needs the extra assets.
const lookDir = join(process.env.GREEN_CODE_HOME || dirname(fileURLToPath(import.meta.url)), "looks")

// A letter of some languages takes two places on the screen, so nothing is measured by its length.
const cells = (text: string) => Bun.stringWidth(text)

// The /config menu can switch off each part of the look.
const wanted = (api: TuiPluginApi, part: "mascot" | "face" | "remarks") => api.kv.get(`green_code_${part}`, true)

function goodFrames(frames: any) {
  return Array.isArray(frames) && frames.length > 0 && frames.every((frame) =>
    frame.ms > 0 && frame.rows.length > 0 && frame.rows.every((row: string, y: number) =>
      typeof row === "string" && frame.fg[y].length === row.length && frame.bg[y].length === row.length))
}

// Without a usable file the screen still opens, with text only.
function readArt(id: string): Art | undefined {
  try {
    const path = id === "bold" ? new URL("./buddy.json", import.meta.url) : join(lookDir, id + ".json")
    const art = JSON.parse(readFileSync(path, "utf8"))
    const faces = ["idle", "thinking", "writing", "error", "done"].map((state) => art.face.states[state])
    const all = [art.big.states.wake, art.big.states.idle, art.phone.states.idle, ...faces]
    const colors = Object.values(art.palette)
    if (!colors.every((color) => /^#[0-9a-f]{6}$/i.test(String(color)))) return
    if (all.every(goodFrames) && Array.isArray(art.remarks)) return art
  } catch {}
}

function selectedArt(api: TuiPluginApi) {
  const cache = new Map<string, Art | undefined>()
  const read = (id: string) => {
    if (!cache.has(id)) cache.set(id, readArt(id))
    return cache.get(id)
  }
  return createMemo(() => {
    const theme = api.theme.selected
    const id = mascotFor(theme, api.kv.get("green_code_character", "auto"))
    const art = read(id) ?? read("bold")
    const look = lookFor(theme)
    if (!art || !look || theme === "phosphor") return art
    const ramp = look.scale.split(" ").map((value) => "#" + value)
    const palette = { ...art.palette, ".": ramp[0], P: ramp[1], U: ramp[4], G: ramp[8], L: ramp[9], S: ramp[10], M: ramp[11] }
    if (theme === "cyberpunk-neon") Object.assign(palette, { G: ramp[10], S: ramp[7], L: ramp[6] })
    return { ...art, palette }
  })
}

// Every wake up costs the program about 25 ms of processor time, however little is drawn. So
// after two minutes without a key the drawings hold still, until the next key.
const [resting, setResting] = createSignal(false)

function watchKeys(api: TuiPluginApi) {
  let timer: ReturnType<typeof setTimeout>
  const stir = () => {
    clearTimeout(timer)
    timer = setTimeout(() => setResting(true), restMs)
    setResting(false)
  }
  stir()
  onCleanup(api.keymap.intercept("key", stir))
  onCleanup(() => clearTimeout(timer))
}

// Plays the frames in a loop, after the lead when there is one, and sleeps in between.
function Drawing(props: { api: TuiPluginApi; art: Art; frames: Frame[]; lead?: Frame[]; working?: boolean }) {
  const [frame, setFrame] = createSignal(props.frames[0])
  let lead = untrack(() => props.lead) ?? []
  createEffect(() => {
    const { frames } = props
    // The command list has a switch for animations. With it off, the first frame stays.
    if (!props.api.kv.get("animations_enabled", true) || (resting() && !props.working)) {
      setFrame(frames[0])
      return
    }
    const leadMs = totalMs(lead)
    let at = 0
    let timer: ReturnType<typeof setTimeout>
    const show = () => {
      const next = at < leadMs ? frameAt(lead, at, false) : frameAt(frames, at - leadMs)
      setFrame(next)
      at += next.ms
      timer = setTimeout(show, Math.max(next.ms, shortestFrameMs))
    }
    show()
    onCleanup(() => {
      clearTimeout(timer)
      lead = []
    })
  })
  const rows = createMemo(() => runs(frame(), props.art.palette))
  // The two empty colours are left out, so the drawing also sits well on another theme.
  const paper = [props.art.palette["."], props.art.palette.P]
  return (
    <box flexShrink={0} flexDirection="column">
      <Index each={rows()}>{(row) => (
        <box flexDirection="row" height={1}>
          <Index each={row()}>{(run) => (
            <text fg={run().fg} bg={paper.includes(run().bg) ? "transparent" : run().bg} wrapMode="none">{run().text}</text>
          )}</Index>
        </box>
      )}</Index>
    </box>
  )
}

let awake = false

function Buddy(props: { api: TuiPluginApi; art: Art; small: boolean }) {
  // Waking up happens once, not on every return to the start screen.
  const wake = () => {
    if (awake) return
    awake = true
    return props.art.big.states.wake
  }
  return (
    <Show when={props.small} fallback={<Drawing api={props.api} art={props.art} frames={props.art.big.states.idle} lead={wake()} />}>
      <Drawing api={props.api} art={props.art} frames={props.art.phone.states.idle} />
    </Show>
  )
}

// Only a server is worth naming. "ollama" is the local one in opencode.json.
function remoteName(id: string, name: string) {
  return ["ollama", "opencode"].includes(id) ? undefined : name
}

function configModel(api: TuiPluginApi): Model | undefined {
  const [providerID, ...rest] = (api.state.config.model ?? "").split("/")
  const provider = api.state.provider.find((entry) => entry.id === providerID)
  const model = provider?.models[rest.join("/")]
  return model && { name: model.name, provider: remoteName(provider.id, provider.name) }
}

function textsIn(node: any): Array<{ node: any; text: string }> {
  const own = typeof node.plainText === "string" ? [{ node, text: node.plainText.trim() }] : []
  return own.concat((node.getChildren?.() ?? []).flatMap(textsIn))
}

// Finds the row of the prompt box that the face sits in: the agent, the model, the provider.
// Reading it is the only way to know the picked model, plugins are not told. If a new version
// draws the row another way, nothing is found and the look goes on without it.
function promptRow(face: any, offers: Offer[]) {
  const own = textsIn(face).map((entry) => entry.node)
  let row = face.parent
  for (let level = 0; row && level < 4; level++, row = row.parent) {
    const labels = textsIn(row).filter((entry) => entry.text && !own.includes(entry.node))
    // A model may be named like another word in the row, such as "auto". Only the model is
    // followed by the name of its provider.
    for (const [at, label] of labels.entries()) {
      const provider = labels[at + 1]
      const offer = offers.find((entry) => entry.name === label.text && entry.providerName === provider?.text)
      if (offer) return { labels, offer, provider, width: row.width as number }
    }
  }
}

// A plain copy, so a check after every key does not walk the program's live list.
function offered(api: TuiPluginApi) {
  return createMemo(() => api.state.provider.flatMap((provider): Offer[] =>
    Object.values(provider.models).map((model) => ({
      name: model.name, providerID: provider.id, providerName: provider.name,
    }))))
}

// The face in the prompt box. On a narrow screen the row breaks into pieces when it is too
// long, so the provider's name goes first and then the face.
function PromptFace(props: { api: TuiPluginApi; art?: Art; state: string; onModel?: (model: Model) => void }) {
  let box: any
  const [fits, setFits] = createSignal(true)
  const offers = offered(props.api)
  const face = () => (wanted(props.api, "face") ? props.art : undefined)
  // The provider's name belongs to the program, so it comes back when it need not be hidden any more.
  let hidden: any
  const hide = (label?: any) => {
    if (hidden === label) return
    if (hidden && !hidden.isDestroyed) hidden.visible = true
    if (label) label.visible = false
    hidden = label
  }
  const check = () => {
    const row = promptRow(box, offers())
    if (!row) return hide()
    const { name, providerID, providerName } = row.offer
    props.onModel?.({ name, provider: remoteName(providerID, providerName) })
    const full = row.labels.reduce((sum, entry) => sum + cells(entry.text) + 1, face()?.face.cols ?? 0)
    // The program's own cloud provider carries the program's name, so it is never shown.
    const drop = full > row.width || providerID === "opencode"
    hide(drop ? row.provider.node : undefined)
    setFits((drop ? full - cells(providerName) - 1 : full) <= row.width)
  }
  // The row changes with a key, a click in a list, or the size of the screen, and it has its
  // new width only after the next drawing.
  let timer: ReturnType<typeof setTimeout>
  const checkSoon = () => {
    clearTimeout(timer)
    timer = setTimeout(check, 50)
  }
  const size = useTerminalDimensions()
  createEffect(() => {
    size()
    offers()
    face()
    props.api.ui.dialog.open
    checkSoon()
  })
  onCleanup(props.api.keymap.intercept("key", checkSoon))
  onCleanup(() => {
    clearTimeout(timer)
    hide()
  })
  return (
    <box ref={box} flexShrink={0}>
      <Show when={fits() && face()}>{(art) => <Drawing api={props.api} art={art()} frames={art().face.states[props.state]} working={["thinking", "writing"].includes(props.state)} />}</Show>
    </box>
  )
}

// What a chat is doing, for the face: at work, in trouble, or done a moment ago.
function chatFace(api: TuiPluginApi, sessionID: () => string | undefined) {
  const [now, setNow] = createSignal(0)
  const [finishedAt, setFinishedAt] = createSignal<number>()
  const busy = createMemo(() => {
    const id = sessionID()
    return !!id && ["busy", "retry"].includes(api.state.session.status(id)?.type ?? "")
  })
  createEffect((before) => {
    if (before && !busy()) {
      const finished = performance.now()
      setNow(finished)
      setFinishedAt(finished)
      const timer = setTimeout(() => setNow(finished + doneMs), doneMs)
      onCleanup(() => clearTimeout(timer))
    }
    return busy()
  }, false)
  const state = createMemo(() => faceState(api.state, sessionID(), finishedAt(), now()))
  return { state, busy }
}

// What the running request of a chat is doing, in one line: "waiting for the model · 25 s".
// It is empty while nothing runs, and its time goes on once a second.
function chatActivity(api: TuiPluginApi, sessionID: () => string | undefined) {
  const [second, setSecond] = createSignal(0)
  const busy = createMemo(() => {
    const id = sessionID()
    return !!id && ["busy", "retry"].includes(api.state.session.status(id)?.type ?? "")
  })
  createEffect(() => {
    if (!busy()) return
    const timer = setInterval(() => setSecond((value) => value + 1), 1000)
    onCleanup(() => clearInterval(timer))
  })
  const activity = createMemo((before: ReturnType<typeof activityOf>) => {
    second()
    const id = sessionID()
    if (!id || !busy()) return undefined
    const parts = (message: string) => api.state.part(message)
    return activityOf({ busy: true, messages: api.state.session.messages(id), parts, now: Date.now(), before })
  }, undefined)
  return createMemo(() => activityText(activity(), Date.now()))
}

function ChatFace(props: { api: TuiPluginApi; art?: Art; sessionID: string }) {
  const face = chatFace(props.api, () => props.sessionID)
  return <PromptFace api={props.api} art={props.art} state={face.state()} />
}

function folder(api: TuiPluginApi) {
  return api.state.path.directory || process.cwd()
}

// Room for the empty lines and the remark, on top of what the start screen must show.
function roomy(size: { width: number; height: number }) {
  return size.height >= (layout(size.width, size.height) === "wide" ? 23 : 26)
}

function cut(text: string, max: number) {
  if (cells(text) <= max) return text
  const letters = [...text]
  while (letters.length > 0 && cells(letters.join("")) > max - 1) letters.pop()
  return letters.join("") + "…"
}

// shortPath counts letters, so a path with wide ones gets fewer of them.
function fitPath(path: string, max: number) {
  let letters = max
  while (letters > 0 && cells(shortPath(path, homedir(), letters)) > max) letters--
  return shortPath(path, homedir(), letters)
}

function StartBlock(props: { api: TuiPluginApi; art?: Art; model?: Model; width?: number }) {
  const size = useTerminalDimensions()
  const theme = () => props.api.theme.current
  const shape = createMemo(() => (props.art && wanted(props.api, "mascot") ? layout(size().width, size().height) : "bare"))
  const wide = () => shape() === "wide"
  // Stacked, the empty lines are the first thing a short screen can do without.
  const airy = () => wide() || roomy(size())
  const gap = 5
  // The prompt box is at most 75 columns wide, and the page keeps 2 free on each side.
  const max = () => (props.width ?? Math.min(75, size().width - 4)) - (wide() ? props.art!.big.cols + gap : 0)
  const name = () => cut(props.model?.name ?? "", max())
  const provider = () => {
    const text = props.model?.provider ? ` · ${props.model.provider}` : ""
    return cells(name() + text) <= max() ? text : ""
  }
  return (
    <box flexShrink={0} flexDirection={wide() ? "row" : "column"} alignItems="center">
      <Show when={shape() !== "bare" && props.art}>
        {(art) => <Buddy api={props.api} art={art()} small={!wide()} />}
      </Show>
      <Show when={shape() === "narrow" && airy()}><box height={1} /></Show>
      <box flexShrink={0} flexDirection="column" alignItems={wide() ? "flex-start" : "center"} paddingLeft={wide() ? gap : 0}>
        <Show when={max() >= 63 && props.width}><Wordmark api={props.api} /></Show>
        <text fg={theme().text} wrapMode="none"><b>{cut(greeting(process.env.GREEN_CODE_USER), max())}</b></text>
        <Show when={airy()}><box height={1} /></Show>
        <Show when={!props.width || max() < 63}><text fg={theme().primary} wrapMode="none"><b>{product}</b></text></Show>
        <box flexDirection="row" height={1}>
          <text fg={theme().text} wrapMode="none">{name()}</text>
          <text fg={theme().accent} wrapMode="none">{provider()}</text>
        </box>
        <text fg={theme().textMuted} wrapMode="none">{fitPath(folder(props.api), max())}</text>
      </box>
    </box>
  )
}

function Wordmark(props: { api: TuiPluginApi }) {
  const theme = () => props.api.theme.current
  const rows = [
    " ▄▄▄▄ ▄ ▄▄▄  ▄▄▄   ▄▄▄  ▄▄▄▄         ▄▄▄▄  ▄▄▄   ▄▄▄█  ▄▄▄ ",
    "█   █ █▀    █▄▄▄█ █▄▄▄█ █   █  ▄▄▄▄ █     █   █ █   █ █▄▄▄█",
    " ▀▀▀█ █     ▀▄▄▄▄ ▀▄▄▄▄ █   █        ▀▄▄▄ ▀▄▄▄▀ ▀▄▄▄█ ▀▄▄▄▄ ▄▄▄",
    " ▀▀▀",
  ]
  return <box height={5} flexDirection="column">
    <Index each={rows}>{(line, i) => <text fg={i === 0 ? theme().secondary : theme().primary} wrapMode="none">{line()}</text>}</Index>
  </box>
}

// One text buffer for the whole illustration, including its blank cells.
function Brain(props: { api: TuiPluginApi; samples: string[]; mode: string }) {
  const [tick, setTick] = createSignal(0)
  createEffect(() => {
    if (resting() || !props.api.kv.get("animations_enabled", true) || props.api.ui.dialog.open) return
    const timer = setInterval(() => setTick((value) => value + 1), 250)
    onCleanup(() => clearInterval(timer))
  })
  const scale = createMemo(() => (lookFor(props.api.theme.selected) ?? looks[0]).scale.split(" ").map((s) => RGBA.fromHex("#" + s)))
  const picture = createMemo(() => {
    const colors = scale()
    const rows = brainRows(props.samples, props.api.theme.selected, props.mode, tick())
    return new StyledText(rows.flatMap((row, y) => row.map((run, i) => ({
      __isChunk: true as const, fg: colors[run.fg], bg: colors[run.bg],
      text: (y && !i ? "\n" : "") + run.text,
    }))))
  })
  // JSX coerces the content prop to a string. The actual text buffer accepts styled chunks.
  let buffer: TextRenderable | undefined
  createEffect(() => {
    if (buffer && !buffer.isDestroyed) buffer.content = picture()
  })
  return <text ref={buffer} flexShrink={0} width={props.samples[0].length} height={props.samples.length / 2} wrapMode="none" />
}

function Home(props: { api: TuiPluginApi; art?: Art; model?: Model }) {
  const size = useTerminalDimensions()
  const mode = () => props.api.kv.get<string>("green_code_brain", "blocks")
  const room = () => size().width - 4
  let data: Record<string, string[]> | undefined
  const samples = createMemo(() => {
    if (mode() === "off" || !lookFor(props.api.theme.selected)) return
    const width = brainWidth(room(), size().height)
    if (!width) return
    try {
      data ??= JSON.parse(readFileSync(join(lookDir, "brain.json"), "utf8"))
      const rows = data?.[width]
      if (Array.isArray(rows) && rows.length === width * 2 / 3 &&
          rows.every((row) => typeof row === "string" && row.length === width && /^[0-9ab]+$/.test(row))) return rows
    } catch {}
  })
  const left = () => Math.min(90, room() - (samples()?.[0].length ?? 0) - 6)
  return (
    <Show when={samples()} fallback={<StartBlock {...props} />}>
      {(art) => <box flexDirection="row" alignItems="center" flexShrink={0} gap={6}>
        <box width={left()} flexShrink={0}><StartBlock {...props} width={left()} /></box>
        <Brain api={props.api} samples={art()} mode={mode()} />
      </box>}
    </Show>
  )
}

function Remark(props: { api: TuiPluginApi; remarks: string[] }) {
  const size = useTerminalDimensions()
  const [elapsed, setElapsed] = createSignal(0)
  createEffect(() => {
    if (resting() || !props.api.kv.get("animations_enabled", true)) return
    const timer = setInterval(() => setElapsed((before) => before + remarkMs), remarkMs)
    onCleanup(() => clearInterval(timer))
  })
  const fitting = createMemo(() => props.remarks.filter((remark) => remark.length <= size().width - 4))
  return (
    <Show when={roomy(size())}>
      <box flexShrink={1} minHeight={1} flexDirection="column" alignItems="center">
        <box height={2} minHeight={0} flexShrink={1} />
        <text fg={props.api.theme.current.accent} flexShrink={0} wrapMode="none">{remarkAt(fitting(), elapsed(), remarkMs)}</text>
      </box>
    </Show>
  )
}

function Footer(props: { api: TuiPluginApi }) {
  const size = useTerminalDimensions()
  const theme = () => props.api.theme.current
  const servers = createMemo(() => {
    const list = props.api.state.mcp()
    return {
      on: list.filter((server) => server.status === "connected").length,
      failed: list.some((server) => server.status === "failed"),
    }
  })
  const shown = () => servers().on > 0 || servers().failed
  const stamp = () => {
    const look = lookFor(props.api.theme.selected)
    return look && size().width >= 90 ? `${look.title}  /look   ·   ${product}` : product
  }
  const left = () => {
    const branch = props.api.state.vcs?.branch
    const max = size().width - 4 - cells(stamp()) - 4 - (shown() ? 18 : 0)
    return fitPath(folder(props.api) + (branch ? `:${branch}` : ""), max)
  }
  return (
    <box width="100%" flexShrink={0} flexDirection="row" gap={2} paddingX={2} paddingY={1}>
      <text fg={theme().textMuted} wrapMode="none">{left()}</text>
      <Show when={shown()}>
        <box flexDirection="row" flexShrink={0}>
          <text fg={servers().failed ? theme().error : theme().success}>{"• "}</text>
          <text fg={theme().text}>{`${servers().on} MCP`}</text>
          <text fg={theme().textMuted}>{" /status"}</text>
        </box>
      </Show>
      <box flexGrow={1} />
      <text fg={theme().textMuted} flexShrink={0} wrapMode="none">{stamp()}</text>
    </box>
  )
}

function SideStamp(props: { api: TuiPluginApi; sessionID: string }) {
  const theme = () => props.api.theme.current
  const place = createMemo(() => {
    const session = props.api.state.session.get(props.sessionID)
    const branch = props.api.state.vcs?.branch
    const path = fitPath((session?.directory || folder(props.api)) + (branch ? `:${branch}` : ""), 36)
    const end = path.lastIndexOf("/") + 1
    return { parent: path.slice(0, end), name: path.slice(end) }
  })
  return (
    <box flexShrink={0} flexDirection="column" gap={1}>
      <box flexDirection="row" height={1}>
        <text fg={theme().textMuted} wrapMode="none">{place().parent}</text>
        <text fg={theme().text} wrapMode="none">{place().name}</text>
      </box>
      <box flexDirection="row" height={1}>
        <text fg={theme().success}>{"• "}</text>
        <text fg={theme().text}><b>{product}</b></text>
      </box>
    </box>
  )
}

function title(api: TuiPluginApi) {
  const route = api.route.current
  const id = route.name === "session" && "params" in route && route.params?.sessionID
  const chat = typeof id === "string" ? api.state.session.get(id)?.title : undefined
  // A chat has a made up title with a date until the model names it.
  if (!chat || /^(New|Child) session - \d{4}-/.test(chat)) return product
  // The model writes this name, and a terminal acts on some of the characters it could put in.
  const clean = chat.replace(/[\p{Cc}\p{Cf}]/gu, "").trim()
  return clean ? `${product} | ${cut(clean, 40)}` : product
}

// The program sets its own title on every screen change. Its calls are answered with ours,
// because setting ours afterwards depends on who is last.
function keepTitle(api: TuiPluginApi) {
  // The person switched titles off for every program, the launcher says.
  if (process.env.GREEN_CODE_NO_TITLE) return
  const renderer = api.renderer
  const send = renderer.setTerminalTitle
  if (typeof send !== "function") return
  // An empty title is the program clearing it, at the end or when titles are switched off.
  renderer.setTerminalTitle = (text) => send.call(renderer, text && untrack(() => title(api)))
  onCleanup(() => { renderer.setTerminalTitle = send })
  createEffect(() => {
    if (api.kv.get("terminal_title_enabled", true)) send.call(renderer, title(api))
  })
}

// The program says goodbye with its own name in big letters and its own command for opening
// the chat again. It writes that after the screen is gone, when nothing of the look is drawn
// any more. The screen puts the terminal's own way of writing back as its last act, so that
// is the one that changes the words on their way out. A version of the program that keeps
// it elsewhere says goodbye in its own words.
function keepGoodbye(api: TuiPluginApi) {
  const renderer = api.renderer as any
  const write = renderer.realStdoutWrite
  if (typeof write !== "function" || write.greenCode) return
  const own = function (this: unknown, chunk: unknown, ...rest: unknown[]) {
    return write.call(this, ownGoodbye(chunk, product), ...rest)
  }
  own.greenCode = true
  renderer.realStdoutWrite = own
}

// Installing is the only way to load a theme. It also leaves a copy in a folder of the program,
// where every other setup of it on this computer would list the theme, and where an older copy
// wins over a newer file. The theme stays loaded without the copy.
async function loadTheme(api: TuiPluginApi, name: string) {
  const file = name + ".json"
  const config = api.state.path.config || join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "opencode")
  // The second place is used when the screen starts in a folder that contains the settings.
  const beside = dirname(process.env.OPENCODE_TUI_CONFIG || fileURLToPath(import.meta.url))
  const places = [join(config, "themes", file), join(beside, ".opencode", "themes", file)]
  const empty = places.filter((place) => !existsSync(place))
  const source = name === "phosphor" ? fileURLToPath(new URL("./phosphor.json", import.meta.url)) : join(lookDir, file)
  if (!existsSync(source)) return
  await api.theme.install(source).catch(() => {})
  for (const place of empty) {
    // A copy that cannot be removed must not cost the whole look.
    try {
      if (existsSync(place) && readFileSync(place).equals(readFileSync(source))) rmSync(place)
    } catch {}
  }
}

// The theme named in tui.json wins at every start, over whatever was picked in the theme
// list. So a pick made here is remembered and put back. It has a key of its own, because the
// program's own key is shared with every other setup of it on this computer. The program
// writes that key with every pick, and each time it gets its old value back.
function keepTheme(api: TuiPluginApi) {
  const key = "green_code_theme"
  const shared = api.kv.get<string | undefined>("theme")
  const picked = api.kv.get<string | undefined>(key)
  if (picked && api.theme.has(picked)) api.theme.set(picked)
  let last = api.theme.selected
  createEffect(() => {
    if (api.kv.get("theme") !== shared) api.kv.set("theme", shared)
  })
  createEffect(() => {
    const selected = api.theme.selected
    if (selected === last) return
    last = selected
    api.kv.set(key, selected === "phosphor" ? undefined : selected)
  })
}

// The typing area. The program draws it as a tinted slab with a thick bar on its left. Here the
// same box is taken apart: the bar, the tint and the two rows under the words are switched
// off, and the mascot, a cable under the words and two rows of this look are drawn around what
// is left, the text field. Typing, the lists and sending stay the program's. What its two rows
// said is read off them, as the face does, and shown again.

const typingKey = "green_code_typing"
// What the program's own start screen offers as examples, for the box as the program draws it.
const stockExamples = {
  normal: ["Fix a TODO in the codebase", "What is the tech stack of this project?", "Fix broken tests"],
  shell: ["ls -la", "git status", "pwd"],
}
const ownExamples = { normal: ["What should we work on?"], shell: ["A command for the shell"] }
const signalMs = 160
// A version of the program that builds its box another way keeps the box it draws.
const [cableFits, setCableFits] = createSignal(true)
const ownTyping = (api: TuiPluginApi) => api.kv.get<string>(typingKey, "cable") !== "stock" && cableFits()

const thin = {
  topLeft: " ", topRight: " ", bottomLeft: " ", bottomRight: " ", horizontal: "─", vertical: "│",
  topT: " ", bottomT: " ", leftT: " ", rightT: " ", cross: " ",
}

function findNode(node: any, test: (node: any) => boolean): any {
  if (!node) return
  if (test(node)) return node
  for (const child of node.getChildren?.() ?? []) {
    const hit = findNode(child, test)
    if (hit) return hit
  }
}

// A text keeps its words in one piece, also where part of it has another colour.
function wordsIn(node: any): Array<{ node: any; text: string }> {
  if (typeof node.plainText === "string") return [{ node, text: node.plainText.trim() }]
  return (node.getChildren?.() ?? []).flatMap(wordsIn)
}

// The parts of the program's box, found from the text field upward.
function boxParts(holder: any) {
  const area = findNode(holder, (node) => String(node.id).startsWith("textarea"))
  const slab = area?.parent
  const bar = slab?.parent
  const root = bar?.parent
  const [first, cap, keys] = root?.getChildren?.() ?? []
  const status = slab?.getChildren?.()[1]
  if (!root || first !== bar || !cap || !keys || !status) return
  // The list of commands and files opens above the words. It is drawn beside the box, not in it.
  const list = (holder.getChildren?.() ?? []).find((node: any) => node !== root && node.getChildren?.().length > 0)
  return { area, slab, bar, root, cap, keys, status, list }
}
type BoxParts = NonNullable<ReturnType<typeof boxParts>>

// What was set on a part, so that it is set once and not with every key. The stamp tells when
// to set it again: the program puts its tint back with every new theme.
const settled = new WeakMap<object, Record<string, unknown>>()
function put(node: any, key: string, value: unknown, stamp: unknown = value) {
  const record = settled.get(node) ?? {}
  if (record[key] === stamp) return
  node[key] = value
  settled.set(node, { ...record, [key]: stamp })
}

// What the program sets again later on would undo this. Its tint comes back with every theme,
// and it gives the bar a new colour with every change of agent, which switches the whole frame
// of the bar back on, around the words. So a part stops taking those values from anyone.
function deafen(node: any, keys: string[]) {
  const record = settled.get(node) ?? {}
  for (const key of keys) {
    if (record["deaf " + key]) continue
    let owner = Object.getPrototypeOf(node)
    let slot: PropertyDescriptor | undefined
    while (owner && !(slot = Object.getOwnPropertyDescriptor(owner, key))) owner = Object.getPrototypeOf(owner)
    const get = slot?.get
    // Without a getter to pass on, the part would lose the value it has.
    if (!get) continue
    Object.defineProperty(node, key, { configurable: true, get() { return get.call(this) }, set() {} })
    record["deaf " + key] = true
  }
  settled.set(node, record)
}

// The program sets the grey example again whenever it likes, in its own words around it. So
// the field itself drops those words from whatever it is given.
function plainExamples(area: any) {
  if (Object.getOwnPropertyDescriptor(area, "placeholder")) return
  let owner = Object.getPrototypeOf(area)
  let slot: PropertyDescriptor | undefined
  while (owner && !(slot = Object.getOwnPropertyDescriptor(owner, "placeholder"))) owner = Object.getPrototypeOf(owner)
  const { get, set } = slot ?? {}
  if (!get || !set) return
  Object.defineProperty(area, "placeholder", {
    configurable: true,
    get() { return get.call(this) },
    set(value) { set.call(this, plainPlaceholder(value)) },
  })
  const now = get.call(area)
  const text = typeof now === "string" ? now : now?.chunks?.map((chunk: any) => chunk.text).join("")
  if (text) area.placeholder = text
}

// Switches off what makes the box the program's. Asked again after every change on the screen.
function strip(parts: BoxParts, theme: string) {
  const { area, slab, bar, cap, keys, status, list } = parts
  // Asked of the bar itself every time: should its frame come back another way, it goes again.
  if (bar.border !== false) bar.border = false
  deafen(bar, ["borderColor", "borderStyle", "focusedBorderColor", "customBorderChars"])
  if (list) put(list, "customBorderChars", thin)
  for (const side of ["paddingLeft", "paddingRight", "paddingTop"]) put(slab, side, 0)
  for (const row of [cap, keys, status]) put(row, "visible", false)
  put(slab, "backgroundColor", "transparent", theme)
  deafen(slab, ["backgroundColor"])
  put(area, "backgroundColor", "transparent", theme)
  put(area, "focusedBackgroundColor", "transparent", theme)
  deafen(area, ["backgroundColor", "focusedBackgroundColor"])
  put(area, "cursorStyle", { style: "block", blinking: true }, "block")
  plainExamples(area)
}

function hex(color: any) {
  if (typeof color?.r !== "number") return
  return "#" + [color.r, color.g, color.b].map((part) => Math.round(part * 255).toString(16).padStart(2, "0")).join("")
}

const lettered = (entry: { text: string }) => /[\p{L}\p{Nd}]/u.test(entry.text)

// What the program wrote in the rows that are switched off. The row of keys has the keys for
// the commands at its end, in a group of their own, and everything before it is on the left.
function readBox(parts: BoxParts) {
  const labels = wordsIn(parts.status)
  const groups: any[] = parts.keys.getChildren?.() ?? []
  const last = groups.at(-1)
  const end = last && wordsIn(last).some((entry) => /(commands|exit shell mode)$/.test(entry.text)) ? last : undefined
  const words = (nodes: any[]) => nodes.flatMap(wordsIn).filter(lettered).map((entry) => entry.text)
  return {
    status: statusParts(labels.map((entry) => entry.text)),
    agentColor: hex(labels[0]?.node.fg),
    left: words(groups.filter((group) => group !== end)),
    right: words(end ? [end] : []),
    typed: String(parts.area.plainText ?? "").length > 0,
  }
}

type Seen = {
  agent: string; agentColor?: string; notes: string[]; effort?: string; model?: string; provider?: string
  left: string[]; right: string[]; typed: boolean; width: number
}

function Keys(props: { api: TuiPluginApi; parts: Array<{ key?: string; label: string }>; color: string }) {
  const theme = () => props.api.theme.current
  return (
    <box flexDirection="row" flexShrink={0} height={1} gap={2}>
      <For each={props.parts}>{(part) => (
        <box flexDirection="row" flexShrink={0} height={1}>
          <Show when={part.key}>
            <text fg={props.color} bg={theme().backgroundElement} wrapMode="none">{` ${part.key} `}</text>
          </Show>
          <text fg={part.label.includes("[retrying") ? theme().error : theme().textMuted} wrapMode="none">{part.label}</text>
        </box>
      )}</For>
    </box>
  )
}

function Cable(props: { api: TuiPluginApi; art?: Art; host: any; onModel?: (model: Model) => void }) {
  const api = props.api
  const Prompt = api.ui.Prompt
  const theme = () => api.theme.current
  const size = useTerminalDimensions()
  const chat = chatFace(api, () => props.host.session_id)
  const offers = offered(api)
  let frame: any
  let holder: any
  let run: any
  const [seen, setSeen] = createSignal<Seen>(
    { agent: "", notes: [], left: [], right: [], typed: false, width: 0 },
    { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) },
  )
  // The command line mode names no model, so the last one seen stays.
  let known: { model?: string; provider?: string } = {}
  let misses = 0
  // The words of the key for the agents, which the engine swaps for the window share in a chat.
  let agentsKey: string | undefined
  let timer: ReturnType<typeof setTimeout>
  const checkSoon = () => {
    clearTimeout(timer)
    timer = setTimeout(check, 50)
  }
  const check = () => {
    if (!holder || holder.isDestroyed) return
    const parts = boxParts(holder)
    if (!parts) {
      // Once could be a screen that is still being built.
      if (++misses > 3) setCableFits(false)
      else checkSoon()
      return
    }
    misses = 0
    strip(parts, api.theme.selected)
    const read = readBox(parts)
    agentsKey = read.right.find((text) => text.endsWith(" agents")) ?? agentsKey
    const { model, provider } = read.status
    const offer = offers().find((entry) => entry.name === model && (!provider || entry.providerName === provider))
    if (offer) props.onModel?.({ name: offer.name, provider: remoteName(offer.providerID, offer.providerName) })
    // The program's own cloud provider carries the program's name, so it is never shown.
    if (model) known = { model, provider: offer?.providerID === "opencode" ? undefined : provider }
    setSeen({
      agent: read.status.agent, agentColor: read.agentColor, notes: read.status.notes, effort: read.status.effort,
      ...known, left: read.left, right: read.right, typed: read.typed, width: frame?.width ?? 0,
    })
  }
  // The rows change with a key, a pick in a list, the size of the screen or the state of the
  // chat, and they have their new words only after the next drawing.
  createEffect(() => {
    size()
    offers()
    api.ui.dialog.open
    api.theme.selected
    chat.state()
    // A chat that is opened brings the effort of its last message, once its messages are there.
    const id = props.host.session_id
    if (id) api.state.session.messages(id).length
    checkSoon()
  })
  onMount(check)
  onCleanup(api.keymap.intercept("key", checkSoon))
  onCleanup(() => clearTimeout(timer))

  const moving = () => api.kv.get("animations_enabled", true)
  const [step, setStep] = createSignal(0)
  createEffect(() => {
    if (!chat.busy()) {
      // The last numbers of an answer arrive with its end or just after it.
      const late = setTimeout(check, 500)
      onCleanup(() => clearTimeout(late))
      return
    }
    const fast = moving()
    let beats = 0
    const beat = setInterval(() => {
      if (fast) setStep((value) => value + 2)
      if (++beats % (fast ? 6 : 1) === 0) check()
    }, fast ? signalMs : 1000)
    onCleanup(() => clearInterval(beat))
  })

  const ink = createMemo(() => {
    const colors = theme()
    const palette = props.art?.palette
    // On a theme that is not one of the looks the mascot keeps its colours and the rest follows the theme.
    const own = lookFor(api.theme.selected) ? palette : undefined
    return {
      body: palette?.G ?? colors.primary,
      unlit: own?.U ?? colors.border,
      lit: own?.L ?? colors.accent,
      soft: own?.S ?? colors.secondary,
      bright: own?.M ?? colors.text,
    }
  })
  const face = () => (wanted(api, "face") ? props.art : undefined)
  const width = () => seen().width || size().width - 4
  const narrow = () => width() < 60
  const gap = () => (narrow() ? 1 : 2)
  // Where the words start: the blank at the edge, the mascot or the socket, the bend, the gap.
  const indent = () => (narrow() ? 0 : 1) + (face() ? 8 : 1) + 1 + gap()
  const cable = () => (!chat.busy() && seen().typed ? ink().lit : ink().unlit)
  const signal = createMemo(() => (chat.busy() && moving() ? signalAt(step(), run?.width ?? 0) : { from: 0, cells: 0, skip: 0 }))
  const glow = () => {
    const { lit, body, bright } = ink()
    return [lit, lit, body, body, bright].slice(signal().skip, signal().skip + signal().cells)
  }
  const sides = () => (narrow() ? { left: 0, right: 1 } : { left: indent() - 1, right: 2 })
  const hints = createMemo(() => {
    const shown = api.kv.get(statusKey, true) !== false ? withoutDoubles(seen().left, seen().right, agentsKey) : seen()
    return hintLine(shown.left, shown.right, width() - sides().left - sides().right, cells)
  })

  return (
    <box ref={frame} width="100%" flexShrink={0} flexDirection="column">
      <box width="100%" flexDirection="row">
        <Show when={!narrow()}><box width={1} flexShrink={0} /></Show>
        <Show when={face()} fallback={<box width={1} flexShrink={0}><text fg={ink().body}>█</text></box>}>
          {(art) => (
            <box width={8} flexShrink={0} flexDirection="column">
              <text fg={ink().body} wrapMode="none">{" ▗▄▄▄▄▖ "}</text>
              <box flexDirection="row" height={1}>
                <text fg={ink().body}>▐</text>
                <box backgroundColor={theme().backgroundElement}>
                  <Drawing api={api} art={art()} frames={art().face.states[chat.state()]} working={chat.busy()} />
                </box>
                <text fg={ink().body}>█</text>
              </box>
              <text fg={ink().body} wrapMode="none">{" ▝▘  ▝▘ "}</text>
            </box>
          )}
        </Show>
        <box width={1} flexShrink={0} flexDirection="column">
          <Show when={face()}><box height={1} flexShrink={0} /></Show>
          <text fg={cable()} flexShrink={0}>╮</text>
          <box flexGrow={1} minHeight={0} border={["left"]} borderColor={cable()} customBorderChars={thin} />
          <text fg={cable()} flexShrink={0}>╰</text>
        </box>
        <box flexGrow={1} flexShrink={1} minWidth={0} flexDirection="column">
          <Show when={face()}><box height={1} flexShrink={0} /></Show>
          <box ref={holder} paddingLeft={gap()} paddingRight={2}>
            <Prompt
              sessionID={props.host.session_id}
              visible={props.host.visible}
              disabled={props.host.disabled}
              onSubmit={() => props.host.on_submit?.()}
              ref={props.host.ref}
              placeholders={ownExamples}
            />
          </box>
          <box flexDirection="row" height={1} flexShrink={0}>
            <box ref={run} flexGrow={1} height={1}>
              <box height={1} border={["bottom"]} borderColor={cable()} customBorderChars={thin} />
              <Show when={signal().cells > 0}>
                <box position="absolute" left={signal().from} top={0} height={1} flexDirection="row">
                  <Index each={glow()}>{(color) => <text fg={color()}>━</text>}</Index>
                </box>
              </Show>
            </box>
            <box width={2} flexShrink={0} />
          </box>
        </box>
      </box>
      <box width="100%" flexShrink={0} flexDirection="row" flexWrap="wrap" justifyContent="space-between" columnGap={2}
        paddingLeft={narrow() ? 1 : indent()} paddingRight={narrow() ? 1 : 2}>
        <box flexDirection="row" flexShrink={0} height={1}>
          <text fg={seen().agentColor ?? ink().bright} wrapMode="none">{seen().agent}</text>
          <Show when={seen().notes.length > 0}><text fg={theme().textMuted} wrapMode="none">{" " + seen().notes.join(" ")}</text></Show>
          <Show when={seen().effort}>{(effort) => (
            <box flexDirection="row" height={1}>
              <text fg={ink().unlit}>{" · "}</text>
              <text fg={ink().soft} wrapMode="none">{effort()}</text>
              <Show when={effort() === "ultracode"}><text fg={ink().body}>{" ▂▅█"}</text></Show>
            </box>
          )}</Show>
        </box>
        <box flexDirection="row" flexShrink={0} height={1}>
          <text fg={theme().text} wrapMode="none">{seen().model ?? ""}</text>
          <Show when={seen().model && seen().provider}>
            <text fg={ink().unlit}>{" · "}</text>
            <text fg={ink().soft} wrapMode="none">{seen().provider}</text>
          </Show>
        </box>
      </box>
      <box width="100%" height={1} flexShrink={0} flexDirection="row" justifyContent="space-between"
        paddingLeft={sides().left} paddingRight={sides().right}>
        <Keys api={api} parts={hints().left} color={ink().lit} />
        <Keys api={api} parts={hints().right} color={ink().lit} />
      </box>
      <StatusLine api={api} sessionID={() => props.host.session_id} left={sides().left + 1} busy={chat.busy}
        room={() => width() - sides().left - 1 - sides().right} />
    </box>
  )
}

// ---- The status line ----

const statusKey = "green_code_status"
const gitFirstMs = 2000
const gitLimitMs = 5000

// Whether the folder has changes git knows of. Asked without holding the screen up: never before
// the first drawing, then every ten seconds at most and once after each answer.
function gitState(api: TuiPluginApi, busy: () => boolean) {
  const [dirty, setDirty] = createSignal<boolean>()
  let asking = false
  let wait = gitEveryMs
  let next: ReturnType<typeof setTimeout>
  const ask = () => {
    if (asking || !api.state.vcs?.branch) return
    asking = true
    const began = Date.now()
    // Without its optional locks git only reads. A plain status takes the lock of the index for
    // a moment, and a commit the model makes in that moment fails as if it had done wrong.
    execFile("git", ["--no-optional-locks", "status", "--porcelain"], { cwd: folder(api), timeout: gitLimitMs }, (error, out) => {
      asking = false
      // No answer is no mark. An old one would be a guess.
      setDirty(error ? undefined : gitDirty(String(out)))
      wait = gitWait(wait, Date.now() - began, Boolean((error as { killed?: boolean } | null)?.killed))
    })
  }
  const round = () => {
    ask()
    next = setTimeout(round, wait)
  }
  next = setTimeout(round, gitFirstMs)
  let was = false
  createEffect(() => {
    const now = busy()
    if (was && !now) ask()
    was = now
  })
  onCleanup(() => clearTimeout(next))
  return dirty
}

// One row under the typing area, like the status line of other coding tools: what the request
// is doing, how full the window is, how fast the model wrote, what it wrote in this chat, the
// branch, the time and the folder. The row above already names the agent, the model and the
// effort. `room` is the width the row has, `left` where it starts.
function StatusLine(props: { api: TuiPluginApi; sessionID: () => string | undefined; left: number; room?: () => number; busy: () => boolean }) {
  const api = props.api
  const theme = () => api.theme.current
  const size = useTerminalDimensions()
  // Beside the program's own box nobody says how wide the row is, so it measures itself.
  let row: any
  const [own, setOwn] = createSignal(0)
  const measure = setInterval(() => {
    if (row && !row.isDestroyed && row.width !== own()) setOwn(row.width)
  }, 1000)
  onCleanup(() => clearInterval(measure))
  const room = () => props.room?.() ?? (own() || size().width - 4) - props.left
  const activity = chatActivity(api, props.sessionID)
  const dirty = gitState(api, props.busy)
  const [clock, setClock] = createSignal(clockText(new Date()))
  const tick = setInterval(() => setClock(clockText(new Date())), 5000)
  onCleanup(() => clearInterval(tick))
  const numbers = createMemo(() => {
    const id = props.sessionID()
    if (!id) return {}
    try {
      const messages = api.state.session.messages(id)
      const window = (providerID: string, modelID: string) =>
        api.state.provider.find((entry) => entry.id === providerID)?.models[modelID]?.limit?.context
      return {
        share: windowShare(messages, window),
        speed: speedOf(messages, (message: string) => api.state.part(message)),
        tokens: writtenOf(messages),
      }
    } catch {
      // The row is decoration: a shape a newer version changed must not take the screen down.
      return {}
    }
  })
  const parts = createMemo(() => statusLine({
    activity: activity(), ...numbers(), branch: api.state.vcs?.branch, dirty: dirty(), time: clock(),
    // The start screen has the folder in its last row.
    folder: props.sessionID() ? basename(folder(api)) : undefined,
  }, room(), cells))
  const tone = (name: string) => (name === "bright" ? theme().primary : name === "plain" ? theme().text : theme().textMuted)
  return (
    <Show when={api.kv.get(statusKey, true) !== false}>
      <box ref={(node: any) => (row = node)} width="100%" height={1} flexShrink={0} flexDirection="row" paddingLeft={props.left}>
        <Index each={parts()}>
          {(part, at) => (
            <box flexDirection="row" height={1} flexShrink={0}>
              <Show when={at > 0}><text fg={theme().border}>{" · "}</text></Show>
              <Index each={part().text}>
                {(piece) => <text fg={tone(piece()[1])} wrapMode="none">{piece()[0]}</text>}
              </Index>
            </box>
          )}
        </Index>
      </box>
    </Show>
  )
}

// The switch in the settings turns the typing area back into the one the program draws, with
// the face in its corner as before.
function TypingArea(props: { api: TuiPluginApi; art?: Art; host: any; home?: boolean; onModel?: (model: Model) => void }) {
  const Prompt = props.api.ui.Prompt
  const Slot = props.api.ui.Slot
  const busy = () => {
    const id = props.host.session_id
    return !!id && ["busy", "retry"].includes(props.api.state.session.status(id)?.type ?? "")
  }
  return (
    <Show when={ownTyping(props.api)} fallback={
      <>
        <Show when={props.home} fallback={
          <Prompt
            sessionID={props.host.session_id}
            visible={props.host.visible}
            disabled={props.host.disabled}
            onSubmit={() => props.host.on_submit?.()}
            ref={props.host.ref}
            right={<Slot name="session_prompt_right" session_id={props.host.session_id} />}
          />
        }>
          <Prompt ref={props.host.ref} right={<Slot name="home_prompt_right" />} placeholders={stockExamples} />
        </Show>
        <StatusLine api={props.api} sessionID={() => props.host.session_id} left={2} busy={busy} />
      </>
    }>
      <Cable api={props.api} art={props.art} host={props.host} onModel={props.onModel} />
    </Show>
  )
}

// The list of themes. The program's own list shows the program's name as one of the themes, so
// this one takes its place: the same themes, with the program's own shown as "standard". It
// behaves like the program's list: a theme shows as soon as it is reached, and leaving without
// a pick puts back the one from before.
function themeNames(api: TuiPluginApi) {
  const config = api.state.path.config || join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "opencode")
  const places = [config, join(folder(api), ".opencode"), join(api.state.path.worktree || folder(api), ".opencode")]
  // Themes a person added are files, and the program names each after its file.
  const added = places.flatMap((place) => {
    try {
      return readdirSync(join(place, "themes"))
    } catch {
      return []
    }
  }).filter((file) => file.endsWith(".json")).map((file) => file.slice(0, -5))
  return [...engineThemes, ...looks.map((look) => look.id), ...added]
}

function Themes(props: { api: TuiPluginApi }) {
  const api = props.api
  const before = api.theme.selected
  const choices = themeChoices(themeNames(api), (name: string) => api.theme.has(name))
  let picked = false
  onCleanup(() => {
    if (!picked) api.theme.set(before)
  })
  return (
    <api.ui.DialogSelect
      title="Themes"
      current={before}
      options={choices}
      onMove={(option) => { api.theme.set(option.value) }}
      onFilter={(query) => { api.theme.set(themeFor(choices, query) ?? before) }}
      onSelect={(option) => {
        picked = true
        api.theme.set(option.value)
        api.ui.dialog.clear()
      }}
    />
  )
}

export default {
  id: "green-code-look",
  async tui(api) {
    const [model, setModel] = createSignal<Model | undefined>(undefined, {
      equals: (a, b) => a?.name === b?.name && a?.provider === b?.provider,
    })
    keepGoodbye(api)
    for (const look of looks) await loadTheme(api, look.id)

    const art = createRoot((dispose) => {
      api.lifecycle.onDispose(dispose)
      keepTitle(api)
      keepTheme(api)
      watchKeys(api)
      return selectedArt(api)
    })

    // A command of the same name takes the place of the program's, with its key and its slash word.
    // The program registers its own again when a model is picked, and the newest of two wins, so
    // the priority is what keeps this one in front.
    api.keymap.registerLayer({
      priority: 1,
      commands: [{
        namespace: "palette",
        name: "theme.switch",
        title: "Switch theme",
        category: "System",
        slashName: "themes",
        run: () => api.ui.dialog.replace(() => <Themes api={api} />),
      }],
    })

    api.slots.register({
      order: -100,
      slots: {
        home_logo() {
          return <Home api={api} art={art()} model={model() ?? configModel(api)} />
        },
        home_prompt(_context, props) {
          return <TypingArea api={api} art={art()} host={props} home onModel={setModel} />
        },
        session_prompt(_context, props) {
          return <TypingArea api={api} art={art()} host={props} />
        },
        home_prompt_right() {
          return <PromptFace api={api} art={art()} state="idle" onModel={setModel} />
        },
        session_prompt_right(_context, props) {
          return <ChatFace api={api} art={art()} sessionID={props.session_id} />
        },
        home_bottom() {
          return <Show when={wanted(api, "remarks") && art()}>{(selected) => <Remark api={api} remarks={selected().remarks} />}</Show>
        },
        home_footer() {
          return <Footer api={api} />
        },
        sidebar_footer(_context, props) {
          return <SideStamp api={api} sessionID={props.session_id} />
        },
      },
    })
  },
} satisfies TuiPluginModule
