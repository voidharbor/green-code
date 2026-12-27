/** @jsxImportSource @opentui/solid */
import { existsSync, readFileSync, rmSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import type { TuiPluginApi, TuiPluginModule } from "@opencode-ai/plugin/tui"
import { RGBA, StyledText, type TextRenderable } from "@opentui/core"
import { useTerminalDimensions } from "@opentui/solid"
import { createEffect, createMemo, createRoot, createSignal, Index, onCleanup, Show, untrack } from "solid-js"
import { brainRows, brainWidth, faceState, frameAt, greeting, layout, lookFor, looks, mascotFor, remarkAt, runs, shortPath, totalMs } from "./look-state.mjs"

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

// The face in the prompt box. On a narrow screen the row breaks into pieces when it is too
// long, so the provider's name goes first and then the face.
function PromptFace(props: { api: TuiPluginApi; art?: Art; state: string; onModel?: (model: Model) => void }) {
  let box: any
  const [fits, setFits] = createSignal(true)
  // A plain copy, so a check after every key does not walk the program's live list.
  const offers = createMemo(() => props.api.state.provider.flatMap((provider): Offer[] =>
    Object.values(provider.models).map((model) => ({
      name: model.name, providerID: provider.id, providerName: provider.name,
    }))))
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

function ChatFace(props: { api: TuiPluginApi; art?: Art; sessionID: string }) {
  const [now, setNow] = createSignal(0)
  const [finishedAt, setFinishedAt] = createSignal<number>()
  const busy = createMemo(() => ["busy", "retry"].includes(props.api.state.session.status(props.sessionID)?.type ?? ""))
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
  const state = createMemo(() => faceState(props.api.state, props.sessionID, finishedAt(), now()))
  return <PromptFace api={props.api} art={props.art} state={state()} />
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

export default {
  id: "green-code-look",
  async tui(api) {
    const [model, setModel] = createSignal<Model | undefined>(undefined, {
      equals: (a, b) => a?.name === b?.name && a?.provider === b?.provider,
    })
    for (const look of looks) await loadTheme(api, look.id)

    const art = createRoot((dispose) => {
      api.lifecycle.onDispose(dispose)
      keepTitle(api)
      keepTheme(api)
      watchKeys(api)
      return selectedArt(api)
    })

    api.slots.register({
      order: -100,
      slots: {
        home_logo() {
          return <Home api={api} art={art()} model={model() ?? configModel(api)} />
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
