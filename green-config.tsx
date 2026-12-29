/** @jsxImportSource @opentui/solid */
import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import type { TuiPluginApi, TuiPluginModule } from "@opencode-ai/plugin/tui"
import { useTerminalDimensions } from "@opentui/solid"
import { catchError, createEffect, createMemo, createRoot, createSignal, For, getOwner, Index, onCleanup, Show, untrack } from "solid-js"
import {
  clean, createEffortWatch, createHostedWatch, createRenameWatch, effortChoices, fit, helperEffort, hintRow, lastUsage, move, nameRoom, nextValue, onMessageMs,
  parseAutoApprove, parseProjectCheck, parseVenice, readSetting, saveError, saveSetting, settingsFolder, stepsTo, valueColumn, visible, windowOf,
} from "./config-state.mjs"
import { contextChoices, contextSummary, defaultModel } from "./context-state.mjs"
import { lookFor, looks, mascotChoices, shortPath } from "./look-state.mjs"
import {
  effortFor, listShown, optionLines, optionText, parseFacts, parseNotes, pickHints, pickLines, pickMarks, pickModels, placeOf, recommendedEffort,
  stepIn, summary, windowFor, windowName, wrapLines,
} from "./pick-state.mjs"

type Row = {
  name: string
  value: string
  // A row has either values to go through, or a list of the program's own to open.
  values?: string[]
  set?: (value: string) => void
  opens?: string
  note?: string
}
type Fact = { name: string; value: string }
type Prompt = {
  agent?: string; providerID: string; modelID: string; name: string; provider: string; variant?: string
  // The row it was read from, to look there first the next time.
  row?: any
}
type Servers = Record<string, { status: string }>
type State = ReturnType<typeof createState>

const tabs = ["Status", "Config", "Usage"] as const
const onOff = ["on", "off"]
const browser = "chrome"
const local = ["ollama", "deepthought"]
// The program draws a change with its next frame, and only then can it be read off the screen.
const nextFrameMs = 60
// The launcher names the helpers that can be asked on this computer.
const helpersReady = Boolean(process.env.GREEN_CODE_HELPERS?.trim())

function createSetting(name: string, parse: (text: string) => string) {
  const read = () => parse(readSetting(name))
  const [value, setValue] = createSignal(read())
  const refresh = () => setValue(read())
  const save = (next: string) => saveSetting(name, next)
  return { value, refresh, save }
}

const plain = (node: any) => (typeof node?.plainText === "string" ? node.plainText.trim() : "")

// Reads the picked agent, model and effort off the prompt box, because plugins are not told.
// The box is one of the last things on the screen, so the search starts at the end.
function readPrompt(api: TuiPluginApi, node: any = api.renderer.root): Prompt | undefined {
  const children: any[] = node.getChildren?.() ?? []
  const [dot, name, provider, secondDot, variant] = children.map(plain)
  if (dot === "·" && name) {
    for (const entry of api.state.provider) {
      if (entry.name !== provider) continue
      const model = Object.values(entry.models).find((model) => model.name === name)
      if (!model) continue
      const agent = plain(node.parent?.getChildren()[0])
      const effort = secondDot === "·" ? variant : undefined
      return { agent, name, provider, providerID: entry.id, modelID: model.id, variant: effort, row: node }
    }
  }
  for (const child of children.toReversed()) {
    const found = readPrompt(api, child)
    if (found) return found
  }
}

// A chat of a helper agent has no prompt box. New chats use the model from the config.
function configModel(api: TuiPluginApi): Prompt | undefined {
  const [providerID, ...rest] = (api.state.config.model ?? "").split("/")
  const provider = api.state.provider.find((entry) => entry.id === providerID)
  const model = provider?.models[rest.join("/")]
  return model && { name: model.name, provider: provider!.name, providerID, modelID: model.id }
}

function sessionID(api: TuiPluginApi) {
  const route = api.route.current
  const id = route.name === "session" && "params" in route && route.params?.sessionID
  return typeof id === "string" ? id : undefined
}

function createState(api: TuiPluginApi) {
  const [tab, setTab] = createSignal<(typeof tabs)[number]>("Config")
  const [focus, setFocus] = createSignal<"tabs" | "search" | "list">("search")
  const [query, setQuery] = createSignal("")
  const [index, setIndex] = createSignal(0)
  const autoApprove = createSetting("auto-approve", parseAutoApprove)
  const projectCheck = createSetting("project-check", parseProjectCheck)
  const venice = createSetting("venice", parseVenice)
  const [servers, setServers] = createSignal<Servers>({})
  const [starting, setStarting] = createSignal(false)
  const [problem, setProblem] = createSignal("")
  // Goes up whenever something may have changed that the program does not report.
  const [looks, setLooks] = createSignal(0)

  const lookAgain = () => {
    setLooks((before) => before + 1)
    setTimeout(() => setLooks((before) => before + 1), nextFrameMs)
  }
  const refreshServers = async () => {
    const { data } = await api.client.mcp.status()
    setServers((data ?? {}) as Servers)
  }
  // The menu covers the program's own messages, so it shows a problem itself. The message is
  // for someone who has closed the menu by then.
  const tell = (message: string) => {
    setProblem(message)
    api.ui.toast({ variant: "error", message, duration: 12000 })
  }
  const reset = () => {
    setTab("Config")
    setFocus("search")
    setQuery("")
    setIndex(0)
    setProblem("")
  }
  return {
    tab, setTab, focus, setFocus, query, setQuery, index, setIndex, autoApprove, projectCheck, venice,
    servers, refreshServers, starting, setStarting, looks, lookAgain, problem, setProblem, tell, reset,
    effortWatch: createEffortWatch(helpersReady),
    hostedWatch: createHostedWatch(local),
  }
}

function openMenu(api: TuiPluginApi, state: State) {
  state.autoApprove.refresh()
  state.projectCheck.refresh()
  state.venice.refresh()
  state.refreshServers().catch(() => {})
  state.lookAgain()
  api.ui.dialog.replace(() => <Menu api={api} state={state} />)
}

// The program only has a key that goes on to the next effort, so a pick becomes that many steps.
// True while green-code itself steps through the efforts. The program announces "dispatch" for keys
// only (1.18.34). Should it ever announce these steps too, they must not count as the person's pick.
let stepping = false

function setEffort(api: TuiPluginApi, list: string[], from: string | undefined, to: string) {
  stepping = true
  try {
    for (let step = stepsTo(list, from, to); step > 0; step--) api.keymap.dispatchCommand("variant.cycle")
  } finally {
    stepping = false
  }
}

function variantsOf(api: TuiPluginApi, prompt: Prompt | undefined) {
  return api.state.provider.find((entry) => entry.id === prompt?.providerID)?.models[prompt!.modelID]?.variants
}

function pickEffort(api: TuiPluginApi, state: State, list: string[], from: string | undefined, to: string) {
  if (to === helperEffort) state.effortWatch.picked(performance.now())
  setEffort(api, list, from, to)
}

// The effort the program keeps for each model, by the model's full name.
function rememberedEfforts(api: TuiPluginApi): Record<string, unknown> {
  try {
    return JSON.parse(readFileSync(join(api.state.path.state, "model.json"), "utf8"))?.variant ?? {}
  } catch {
    return {}
  }
}

// Takes ultracode back when it was not the person who switched it on, and says so when it was.
// Someone who last used an effort by its old name gets it by the new one.
// The program does not report a changed effort, but it cannot change without a new frame.
function guardEffort(api: TuiPluginApi, state: State) {
  const watch = state.effortWatch
  const renamed = createRenameWatch(rememberedEfforts(api))
  let row: any
  const look = () => {
    const chat = sessionID(api) ?? ""
    // The chat of a helper agent has no prompt box, and searching all of it takes time.
    if (chat && api.state.session.get(chat)?.parentID) return
    const prompt = (row && !row.isDestroyed && readPrompt(api, row)) || readPrompt(api)
    row = prompt?.row
    if (!prompt) return
    // Before anything is typed: a chat with such a model leaves the computer and costs money.
    if (state.hostedWatch.look({ providerID: prompt.providerID, list: api.ui.dialog.open }) === "tell") {
      api.ui.toast({
        variant: "warning",
        message: `This model runs at ${prompt.provider}. The chat and the files it reads are sent there, and you pay for them there.`,
        duration: onMessageMs,
      })
    }
    const variants = variantsOf(api, prompt)
    const offered = Object.keys(variants ?? {})
    const seen = {
      chat,
      model: `${prompt.providerID}/${prompt.modelID}`,
      effort: prompt.variant,
      list: api.ui.dialog.open,
      // The newest messages arrive in one go. After a long run none of them is the person's.
      loaded: !chat || api.state.session.messages(chat).length > 0,
      time: performance.now(),
    }
    const answer = watch.look(seen)
    // A list without "auto" ends at nothing picked, which is the same.
    if (answer === "back" || answer === "none") setEffort(api, offered, prompt.variant, "auto")
    if (answer === "none") {
      api.ui.toast({
        variant: "info",
        message: `ultracode is not available in this start. The effort is ${effortChoices(variants, undefined, helpersReady)?.current ?? "default"}.`,
        duration: onMessageMs,
      })
    }
    if (answer === "tell") {
      api.ui.toast({
        variant: "warning",
        message: "ultracode is on: questions and the files they name go to Claude on your own account, with no limit.",
        duration: onMessageMs,
      })
    }
    // A message cannot be taken down, only replaced.
    if (answer === "off") api.ui.toast({ variant: "info", message: "ultracode is off." })

    const lastEffort = () => api.state.session.messages(chat).findLast((message) => message.role === "user")?.model?.variant
    const rename = renamed.look({ ...seen, offered, lastEffort })
    if (rename) setEffort(api, offered, prompt.variant, "low")
    if (rename === "tell") api.ui.toast({ variant: "info", message: "fast is now called low.", duration: onMessageMs })
  }
  // Right after the frame, while the box still shows exactly what the program has.
  const afterFrame = () => queueMicrotask(look)
  api.renderer.on("frame", afterFrame)
  api.lifecycle.onDispose(() => { api.renderer.off("frame", afterFrame) })
  api.lifecycle.onDispose(api.keymap.on("dispatch", ({ command }) => {
    if (command === "variant.cycle" && !stepping) watch.picked(performance.now())
  }))
  api.lifecycle.onDispose(api.event.on("session.created", (event) => watch.created(event.properties.info.id)))
}

// How many letters of a choice and its note fit in a list of the program's usual width (1.18.34).
// In the widest list it is 108, on a screen of 118 columns or more.
const usualLine = 52

// /effort: what Ctrl+T steps through, as a list to pick from.
function openEffort(api: TuiPluginApi, state: State) {
  const picked = readPrompt(api)
  const choices = effortChoices(variantsOf(api, picked), picked?.variant, helpersReady)
  if (!picked?.agent) {
    api.ui.toast({ variant: "info", message: "The effort is picked where you type. Open a chat and try /effort again." })
    return
  }
  if (!choices) {
    api.ui.toast({ variant: "info", message: `${clean(picked.name)} has only one effort.` })
    return
  }
  const facts = effortFacts(picked.modelID)
  api.ui.dialog.replace(() => (
    <api.ui.DialogSelect
      title="Effort"
      current={choices.current}
      options={choices.values.map((value, at) => ({
        // A level that does not work on this model says that in the place of what it means.
        title: value, value, description: facts?.avoid.includes(value) ? facts.effort : choices.notes[at],
      }))}
      onSelect={(option) => {
        pickEffort(api, state, choices.list, picked.variant, option.value)
        api.ui.dialog.clear()
        // Ultracode has a message of its own.
        if (option.value !== helperEffort) api.ui.toast({ variant: "info", message: `Effort: ${option.value}` })
      }}
    />
  ))
  // A model on which no level changes anything: said beside the list, which has no line for it.
  if (facts?.effort && facts.avoid.length === 0) api.ui.toast({ variant: "info", message: facts.effort, duration: onMessageMs })
  // The usual width cuts a long line off, and what ultracode costs is at the end of its line.
  if (choices.values.some((value, at) => `${value} ${choices.notes[at]}`.length > usualLine)) api.ui.dialog.setSize("xlarge")
}

// ---- Model, window and effort on one screen ----

type EngineStore = {
  model: {
    current: () => { providerID: string; modelID: string } | undefined
    recent?: () => { providerID: string; modelID: string }[]
    set: (model: { providerID: string; modelID: string }, options?: { recent?: boolean }) => void
    variant: { current: () => string | undefined; set: (value: string | undefined) => void }
  }
}
type PickRow = ReturnType<typeof pickModels>[number]
type PickLine = { head?: string; gap?: boolean; info?: string; row?: PickRow; recent?: boolean }

// The engine keeps the picked model and effort in a store that plugins are not handed. A dialog
// is drawn within that store's reach, so it is among what the dialog can see (1.18.34).
function engineStore(): EngineStore | undefined {
  let owner: any = getOwner()
  while (owner && !owner.context) owner = owner.owner
  const seen = owner?.context ?? {}
  return Object.getOwnPropertySymbols(seen).map((id) => seen[id]).find((value) =>
    typeof value?.model?.set === "function" && typeof value.model.current === "function" &&
    typeof value.model.variant?.set === "function" && typeof value.model.variant.current === "function")
}

// One plain line per model, and for some a word about their effort. The file lies beside this
// one, where a server could put its own.
function readNotes() {
  try {
    const text = readFileSync(new URL("./model-notes.json", import.meta.url), "utf8")
    return { notes: parseNotes(text), facts: parseFacts(text) as Record<string, { effort: string; avoid: string[] }> }
  } catch {
    return { notes: {}, facts: {} as Record<string, { effort: string; avoid: string[] }> }
  }
}

// What the file says about the effort of a model. A window of a model is that model.
function effortFacts(modelID: string | undefined) {
  if (!modelID) return
  const facts = readNotes().facts
  return facts[modelID] ?? facts[modelID.replace(/-[0-9]{1,4}k$/, "")]
}

// For the model green-code starts on, the window is also kept for new chats. /context owns that
// choice, so its code saves it. Answers what to add to the message.
function keepWindow(api: TuiPluginApi, label: string) {
  const choices = contextChoices(api.state)
  if (choices.current === label || !choices.options.some((option) => option.value === label)) return ""
  choices.pick(label)
  return " New chats start with this window too."
}

// A fault in the screen would take the whole program down with it. The engine's own list is the
// way out: whatever goes wrong while the screen is made, drawn again or a key is used, that list
// opens. Not with an ErrorBoundary: the engine makes a dialog anew when one of those changes, and
// the screen would be made and fail again without end.
function Pick(props: { api: TuiPluginApi; state: State; plain: () => void }) {
  let left = false
  const leave = () => {
    if (left) return
    left = true
    queueMicrotask(props.plain)
  }
  return catchError(() => <PickScreen api={props.api} state={props.state} leave={leave} />, leave) ?? <box />
}

function PickScreen(props: { api: TuiPluginApi; state: State; leave: () => void }) {
  const { api, state } = props
  const store = engineStore()
  if (!store) {
    // Not this engine's store: the engine's own list still knows how to pick.
    props.leave()
    return <box />
  }
  const size = useTerminalDimensions()
  const theme = () => api.theme.current
  const known = readNotes()
  const rows = pickModels(api.state.provider, defaultModel(api.state.config, api.state.provider), known.notes, known.facts)
  const inUse = store.model.current()
  const used = placeOf(rows, inUse)
  // With nothing picked the model decides, which the rows call auto.
  const usedEffort = effortChoices(used?.window.variants, store.model.variant.current(), helpersReady)?.current
  const [query, setQuery] = createSignal("")
  const [at, setAt] = createSignal(0)
  const [wantedWindow, setWantedWindow] = createSignal<string>()
  const [wantedEffort, setWantedEffort] = createSignal<string>()
  const [busy, setBusy] = createSignal(false)
  const [problem, setProblem] = createSignal("")

  const isUsed = (candidate: PickRow | undefined) => Boolean(candidate && used && rows[used.at] === candidate)
  const window = () => row() && windowFor(row(), wantedWindow(), inUse)
  const efforts = () => effortChoices(window()?.variants, undefined, helpersReady)
  const effort = () => effortFor(efforts(), wantedEffort(), isUsed(row()) ? usedEffort : undefined, row()?.avoid)

  const hosted = (entry: PickRow | undefined) => Boolean(entry && !local.includes(entry.providerID))
  // What a model is for, or its window when nobody has written that down.
  const about = (entry: PickRow) => {
    const own = entry.windows.find((window) => window.recommended)
    return entry.note || (own?.size === undefined ? "" : `${windowName(own.size)} window`)
  }
  // Among the models used last no line above says where a model runs, so its own line does.
  const where = (entry: PickRow) => entry.provider + (hosted(entry) ? ", paid" : "")
  const windowsOf = (entry: PickRow | undefined, picked: PickRow["windows"][number] | undefined) =>
    (entry?.windows ?? []).filter((item) => item.size !== undefined).map((item) => ({
      text: windowName(item.size!), on: item === picked, star: item.recommended,
    }))
  const effortsOf = (entry: PickRow | undefined) =>
    effortChoices(entry?.windows.find((item) => item.recommended)?.variants, undefined, helpersReady)
  const levelsOf = (choices: ReturnType<typeof effortChoices>, picked: string | undefined, entry: PickRow | undefined) =>
    (choices?.values ?? []).map((value: string) => ({
      text: value, on: value === picked, star: value === recommendedEffort(choices, entry?.avoid), off: Boolean(entry?.avoid.includes(value)),
    }))

  // A box in the middle of the screen, as wide as the engine's own lists at most. A screen can
  // be very large, and a list that fills all of it is a wall of small letters.
  const boxWide = () => Math.max(30, Math.min(88, size().width - 2))
  const inner = () => boxWide() - 4
  // In a narrow box a row has no room for what the model is for. It is said under the list.
  const wide = () => boxWide() >= 72
  const optionRoom = () => inner() - 8
  // The most rows each part needs for any model, so the box keeps its size while the pointer moves.
  const windowRows = () => Math.max(1, ...rows.map((entry) => optionLines(windowsOf(entry, undefined), optionRoom()).length))
  const effortRows = () => Math.max(1, ...rows.map((entry) => optionLines(levelsOf(effortsOf(entry), undefined, entry), optionRoom()).length))
  const hints = () => (busy() ? ["one moment…"] : pickHints(query() !== "", !wide()))
  // Every row that is not the list: the title, the search field, the two rows of choices with
  // what the picked one means under each, the keys and the empty rows between them. A narrow box
  // adds what the model is for.
  const fixed = () => windowRows() + effortRows() + (wide() ? 10 : 14)
  // The models used last, as the engine's own list of them has it. A model may be drawn twice,
  // among those and in the section of the place it runs at.
  const recent = [...(store.model.recent?.() ?? [])]
  const lines = createMemo(() => pickLines(rows, recent, query(), true) as PickLine[])
  // The pointer goes from model to model. The lines that name a section are passed over.
  const stops = createMemo(() => lines().flatMap((line, index) => (line.row ? [index] : [])))
  const pointer = () => move(at(), 0, stops().length)
  const pointed = () => stops()[pointer()]
  const row = () => lines()[pointed()]?.row
  const stopOf = (wanted: PickRow | undefined) => Math.max(0, stops().findIndex((index) => lines()[index].row === wanted))
  // As many rows as the list has before anything is typed, a dozen at least. A long list, and a
  // paid service can have more than a hundred models, is shown a part at a time and moved
  // through, so the box stays a box and the two rows of choices stay where they are.
  const listRows = () => Math.max(3, Math.min(Math.max(12, pickLines(rows, recent, "", true).length), listShown, size().height - 2 - fixed()))
  const boxHigh = () => fixed() + listRows()
  // Where the engine puts its own lists, a quarter down, or higher when the box needs the room.
  const boxTop = () => Math.max(0, Math.min(Math.round(size().height / 4), size().height - boxHigh() - 1))
  const view = createMemo((before: { start: number }) =>
    windowOf(pointed() ?? 0, lines().length, listRows(), before.start), { start: 0 })
  setAt(stopOf(used ? rows[used.at] : undefined))
  const nameWidth = () => Math.min(Math.max(8, ...rows.map((entry) => [...entry.name].length)) + 2, wide() ? 32 : inner() - 6)
  const windowNote = () => {
    const picked = window()
    if (!row() || !picked) return ""
    const words = [picked.size === undefined ? "" : `${picked.size.toLocaleString("en-US")} tokens`]
    if (hosted(row())) words.push(`the chat is sent to ${row()!.provider} and paid there`)
    // The chat that is open moves with the pick, which /context never did.
    else if (isUsed(row()) && (picked.size ?? 0) < (used!.window.size ?? 0)) words.push("a longer chat is tidied up at once")
    else if (row()!.windows.length > 1 && row()!.recommended) {
      // The first sentence of what /context says about a window that is not the usual one.
      const said = contextChoices(api.state).options.find((option) => option.value === picked.label)?.description ?? ""
      words.push(picked.recommended ? "the usual window" : said.split(". ")[0].replace(/\.$/, ""))
    }
    return words.filter(Boolean).join(" · ")
  }
  const effortNote = () => {
    const choices = efforts()
    const entry = row()
    if (!choices) return "this model has one effort"
    // What is known of this model comes before what the level means anywhere else: that no level
    // changes anything on it, or that the picked one does not work on it.
    if (entry?.effortNote && (entry.avoid.length === 0 || entry.avoid.includes(effort()!))) return entry.effortNote
    return choices.notes[choices.values.indexOf(effort()!)] ?? ""
  }

  const use = async () => {
    const picked = row()
    const pickedWindow = window()
    const pickedEffort = effort()
    if (!picked || !pickedWindow || busy()) return
    setBusy(true)
    let kept = ""
    try {
      store.model.set({ providerID: picked.providerID, modelID: pickedWindow.entry }, { recent: true })
      // The guard for ultracode looks after every frame, and takes an effort that arrives together
      // with another model for one the model remembered. So the model first, the effort after.
      await new Promise((done) => setTimeout(done, nextFrameMs * 2))
      if (pickedEffort !== undefined) {
        if (pickedEffort === helperEffort) state.effortWatch.picked(performance.now())
        store.model.variant.set(pickedEffort === "default" ? undefined : pickedEffort)
      }
      if (picked.recommended) kept = keepWindow(api, pickedWindow.label)
    } catch {
      // The model is in use by now. What can fail after it is the file for new chats.
      kept = ` ${saveError}`
    }
    api.ui.dialog.clear()
    // Ultracode has a message of its own.
    if (pickedEffort !== helperEffort || kept) {
      api.ui.toast({ variant: kept.includes(saveError) ? "error" : "info", message: summary(picked, pickedWindow, pickedEffort) + "." + kept, duration: onMessageMs })
    }
  }

  const search = (text: string) => {
    const before = row()
    setQuery(text)
    setAt(text ? 0 : stopOf(before ?? (used ? rows[used.at] : undefined)))
  }
  // Answers whether the key was used. Escape and ctrl+c are left to the program, which closes
  // the screen and gives the keys back to the prompt box.
  const press = (key: { name: string; sequence: string; ctrl: boolean; meta: boolean; shift: boolean; super?: boolean }) => {
    if (busy()) return true
    setProblem("")
    if (key.ctrl && (key.name === "n" || key.name === "p")) return setAt(move(pointer(), key.name === "n" ? 1 : -1, stops().length)), true
    if (key.ctrl || key.meta || key.super) return false
    switch (key.name) {
      case "escape":
        if (!query()) return false
        search("")
        return true
      case "up":
      case "down":
        setAt(move(pointer(), key.name === "up" ? -1 : 1, stops().length))
        return true
      case "pageup":
      case "pagedown":
        setAt(move(pointer(), key.name === "pageup" ? -listRows() : listRows(), stops().length))
        return true
      case "home":
      case "end":
        setAt(key.name === "home" ? 0 : move(stops().length, 0, stops().length))
        return true
      case "left":
      case "right":
        if (row() && window()) setWantedWindow(stepIn(row()!.windows.map((entry) => entry.label), window()!.label, key.name === "left" ? -1 : 1))
        return true
      case "tab":
        if (efforts()) setWantedEffort(stepIn(efforts()!.values, effort()!, key.shift ? -1 : 1))
        return true
      case "return":
        if (!row()) setProblem("No model is picked. Clear the search with esc.")
        else void use()
        return true
      case "backspace":
        search([...query()].slice(0, -1).join(""))
        return true
    }
    if (!key.sequence || /\p{C}/u.test(key.sequence)) return false
    search(query() + key.sequence)
    return true
  }
  // Last in line, so everything else that listens for keys still hears them.
  onCleanup(api.keymap.intercept("key", ({ event, consume }) => {
    try {
      if (press(event)) consume()
    } catch {
      props.leave()
    }
  }, { priority: -1 }))

  const ModelRow = (rowProps: { line: PickLine; at: number }) => {
    const entry = () => rowProps.line.row!
    const lit = () => rowProps.at === pointed()
    // The row under the pointer is a bar of the bright colour, as in the engine's own lists.
    const ink = (plain: string) => (lit() ? theme().background : plain)
    const said = () => (rowProps.line.recent ? where(entry()) : about(entry()))
    const starred = () => entry().recommended && !rowProps.line.recent
    // A name longer than the column is shown whole when what is said beside it leaves the room:
    // a paid service has models whose names differ only in the last word.
    const nameRoom = () => Math.max(nameWidth(), Math.min([...entry().name].length + 2, inner() - 6 - [...said()].length))
    return (
      <box flexDirection="row" height={1} flexShrink={0} backgroundColor={lit() ? theme().primary : theme().backgroundPanel}>
        <text width={2} flexShrink={0} fg={ink(theme().textMuted)}>{lit() ? "❯ " : "  "}</text>
        <text width={2} flexShrink={0} fg={ink(theme().primary)}>{isUsed(entry()) ? "● " : "  "}</text>
        <text width={nameRoom()} flexShrink={0} fg={ink(theme().text)} wrapMode="none">{fit(entry().name, nameRoom() - 2)}</text>
        <text width={2} flexShrink={0} fg={ink(theme().secondary)}>{starred() ? "★ " : "  "}</text>
        <Show when={wide()}>
          <text fg={ink(theme().textMuted)} wrapMode="none">{fit(said(), inner() - 6 - nameRoom())}</text>
        </Show>
      </box>
    )
  }
  // The line over a section, set apart as a bar: where its models run, and what that means.
  const Head = (headProps: { text: string }) => (
    <box height={1} flexShrink={0} backgroundColor={theme().backgroundElement}>
      <text fg={theme().secondary} wrapMode="none"><b>{` ${fit(headProps.text, inner() - 2)}`}</b></text>
    </box>
  )
  const Choices = (optionProps: { name: string; values: { text: string; on: boolean; star: boolean; off?: boolean }[]; rows: number }) => {
    return (
      <box flexDirection="row" height={optionProps.rows} flexShrink={0}>
        <text width={8} flexShrink={0} fg={theme().text} wrapMode="none">{optionProps.name}</text>
        <box flexDirection="column" flexShrink={0} height={optionProps.rows}>
          <Show when={optionProps.values.length > 0} fallback={<text fg={theme().textMuted} wrapMode="none">{"—  "}</text>}>
            <For each={optionLines(optionProps.values, optionRoom())}>
              {(line) => (
                <box flexDirection="row" height={1} flexShrink={0}>
                  <For each={line}>
                    {(value) => (
                      <text fg={value.on ? theme().primary : theme().textMuted} flexShrink={0} wrapMode="none">
                        <Show when={value.on} fallback={optionText(value)}><b>{optionText(value)}</b></Show>
                      </text>
                    )}
                  </For>
                </box>
              )}
            </For>
          </Show>
        </box>
      </box>
    )
  }
  const Lines = (lineProps: { text: string; rows: number; indent: number }) => (
    <box height={lineProps.rows} flexShrink={0} flexDirection="column" paddingLeft={lineProps.indent}>
      <Index each={wrapLines(lineProps.text, inner() - lineProps.indent, lineProps.rows)}>
        {(line) => <text fg={theme().textMuted} flexShrink={0} wrapMode="none">{line()}</text>}
      </Index>
    </box>
  )
  const More = (moreProps: { text: string }) => (
    <text fg={theme().textMuted} flexShrink={0} wrapMode="none">{`    ${moreProps.text}`}</text>
  )

  return (
    // The engine's frame for a list starts a quarter down the screen. This box is placed from
    // there, in whole rows (see the settings menu), and covers the frame's own first row.
    <box position="absolute" alignSelf="center" top={boxTop() - Math.round(size().height / 4)} width={boxWide()} height={boxHigh()}
      flexDirection="column" backgroundColor={theme().backgroundPanel} paddingLeft={2} paddingRight={2}>
      <box flexDirection="row" justifyContent="space-between" height={1} flexShrink={0}>
        <text fg={theme().text} wrapMode="none"><b>Model, window and effort</b></text>
        <text fg={theme().textMuted} wrapMode="none">{wide() ? pickMarks : "esc"}</text>
      </box>
      <box height={1} flexShrink={0} />
      <box flexDirection="row" height={1} flexShrink={0}>
        <text fg={theme().accent} width={2} flexShrink={0}>{"⌕"}</text>
        <Show when={query()} fallback={<text fg={theme().textMuted} wrapMode="none">Type to search the models…</text>}>
          <text fg={theme().text} wrapMode="none">{query()}</text>
          <text bg={theme().text}>{" "}</text>
        </Show>
      </box>
      <box height={1} flexShrink={0} />
      <box height={listRows()} flexShrink={0} flexDirection="column">
        <Show when={view().start > 0}><More text={`↑ ${view().start} more`} /></Show>
        <Index each={lines().slice(view().start, view().end)}>
          {(line, index) => (
            <Show when={line().row} fallback={
              <Show when={line().head} fallback={<More text={line().info ?? ""} />}><Head text={line().head!} /></Show>
            }>
              <ModelRow line={line()} at={view().start + index} />
            </Show>
          )}
        </Index>
        <Show when={view().more > 0}><More text={`↓ ${view().more} more`} /></Show>
        <Show when={stops().length === 0 && query() !== ""}>
          <More text={fit(`No model has "${query()}" in its name or its note.`, inner() - 4)} />
        </Show>
        <Show when={rows.length === 0}><More text="No models are listed." /></Show>
      </box>
      <box height={1} flexShrink={0} />
      <Show when={!wide()}>
        <Lines text={row() ? [where(row()!), about(row()!)].filter(Boolean).join(" · ") : ""} rows={2} indent={0} />
        <box height={1} flexShrink={0} />
      </Show>
      {/* What the picked choice means has a row of its own: six levels leave no room beside them. */}
      <Choices name="Window" values={windowsOf(row(), window())} rows={windowRows()} />
      <Lines text={windowNote()} rows={1} indent={8} />
      <Choices name="Effort" values={levelsOf(efforts(), effort(), row())} rows={effortRows()} />
      <Lines text={effortNote()} rows={1} indent={8} />
      <box height={1} flexShrink={0} />
      <Index each={problem() ? [problem()] : hints()}>
        {(line) => (
          <text fg={problem() ? theme().error : theme().textMuted} flexShrink={0} wrapMode="none">{fit(line(), inner())}</text>
        )}
      </Index>
    </box>
  )
}

// Runs one of the program's own commands. Most of them open a list or close every dialog when
// they are done. Either way the menu comes back, on the same row.
function runAndReturn(api: TuiPluginApi, state: State, command: string) {
  if (!api.keymap.dispatchCommand(command).ok) {
    state.tell("This cannot be changed here.")
    return
  }
  createRoot((dispose) => {
    onCleanup(api.lifecycle.onDispose(dispose))
    createEffect(() => {
      if (api.ui.dialog.open) return
      dispose()
      // Untracked, or opening would wake this up again and the menu could never be closed.
      untrack(() => openMenu(api, state))
    })
  })
}

// Notifications and sounds are in the program's config, which only a file can change. The
// program reads that config again each time, so the choice made here is put in at every start.
const noticeKeys = { notifications: "green_code_notifications", sound: "green_code_sounds" } as const

function applyNotices(api: TuiPluginApi) {
  const live = api.tuiConfig.attention as { enabled: boolean; notifications: boolean; sound: boolean }
  const wanted = (part: keyof typeof noticeKeys) => api.kv.get(noticeKeys[part], live.enabled && live[part])
  const [notifications, sound] = [wanted("notifications"), wanted("sound")]
  Object.assign(live, { enabled: notifications || sound, notifications, sound })
}

function commandTitle(api: TuiPluginApi, name: string) {
  const entry = api.keymap.getCommandEntries({ namespace: "palette" }).find((entry) => entry.command.name === name)
  return entry?.command.title
}

// Stays "on" while it is only out of view because the screen is narrow.
function setSidePanel(api: TuiPluginApi, state: State, value: string) {
  api.kv.set("sidebar", value === "on" ? "auto" : "hide")
  // The program also remembers when it was opened by hand, and only its own command ends that.
  const command = "session.sidebar.toggle"
  if (value === "off" && commandTitle(api, command) === "Hide sidebar") runAndReturn(api, state, command)
}

async function setBrowserTools(api: TuiPluginApi, state: State, value: string) {
  if (state.starting()) return
  state.setStarting(true)
  try {
    if (value === "on") await api.client.mcp.connect({ name: browser })
    else await api.client.mcp.disconnect({ name: browser })
    await state.refreshServers()
  } finally {
    state.setStarting(false)
  }
  if (value === "on" && state.servers()[browser]?.status !== "connected") {
    state.tell("The browser tools did not start. They need Node.js and Chrome, see the README.")
  }
}

function connected(servers: Servers) {
  const all = Object.values(servers)
  const count = all.filter((server) => server.status === "connected").length
  return all.length ? `${count} of ${all.length} connected` : "none set up"
}

function openLook(api: TuiPluginApi) {
  api.ui.dialog.replace(() => (
    <api.ui.DialogSelect
      title="Terminal look"
      current={api.theme.selected}
      options={looks.map(({ id, title, description }) => ({ title, description, value: id }))}
      onSelect={({ value }) => {
        api.ui.dialog.clear()
        if (!api.theme.set(value)) {
          api.ui.toast({ variant: "error", message: "Could not load the theme. Check the looks folder." })
        }
      }}
    />
  ))
}

function createRows(api: TuiPluginApi, state: State, prompt: () => Prompt | undefined) {
  const setting = (name: string, choice: ReturnType<typeof createSetting>): Row => ({
    name,
    value: choice.value(),
    values: onOff,
    note: "takes effect at the next start",
    set: (value) => {
      try {
        choice.save(value)
      } catch {
        state.tell(saveError)
      }
      choice.refresh()
    },
  })

  // A row for one saved key of the program. `stored` says what the program keeps for each word.
  const saved = (name: string, key: string, stored: Record<string, unknown>, fallback: string): Row => {
    const values = Object.keys(stored)
    const now = api.kv.get(key)
    return {
      name,
      value: (now !== undefined && values.find((value) => stored[value] === now)) || fallback,
      values,
      set: (value) => api.kv.set(key, stored[value]),
    }
  }
  const yes = { on: true, off: false }
  const picker = (name: string, value: string, opens: string): Row => ({ name, value: `${clean(value)} ›`, opens })

  const effort = (): Row[] => {
    const picked = prompt()
    const choices = effortChoices(variantsOf(api, picked), picked?.variant, helpersReady)
    // Without a prompt box on the screen the picked effort is not known.
    if (!picked?.agent || !choices) return []
    return [{
      name: "Effort",
      value: choices.current,
      values: choices.values,
      note: choices.current === helperEffort ? choices.notes[choices.values.indexOf(helperEffort)] : undefined,
      set: (value) => pickEffort(api, state, choices.list, picked.variant, value),
    }]
  }

  // The bundled terminal looks have no separate light palette.
  const brightness = (): Row[] => lookFor(api.theme.selected) ? [] : [{
    name: "Light or dark",
    value: api.kv.get("theme_mode_lock") ?? "auto",
    values: ["auto", "dark", "light"],
    set: (value) => {
      const locks = value === "auto" || api.theme.mode() === value
      runAndReturn(api, state, locks ? "theme.mode.lock" : "theme.switch_mode")
    },
  }]

  // The program has a part that lists the keys that can follow a first one. It shows them by
  // itself only with these two keys saved, and it reads them when it is switched on.
  const keyHints = (): Row[] => {
    const plugin = api.plugins.list().find((plugin) => plugin.id === "which-key")
    if (!plugin) return []
    const shows = api.kv.get("which_key_pending_preview", false) && api.kv.get("which_key_layout") === "overlay"
    const change = async (value: string) => {
      await api.plugins.deactivate(plugin.id)
      if (value === "off") return
      api.kv.set("which_key_layout", "overlay")
      api.kv.set("which_key_pending_preview", true)
      await api.plugins.activate(plugin.id)
    }
    return [{
      name: "Show key hints",
      value: plugin.active && shows ? "on" : "off",
      values: onOff,
      note: "ctrl+x shows them",
      set: (value) => { change(value).then(state.lookAgain, state.lookAgain) },
    }]
  }

  const notice = (name: string, part: keyof typeof noticeKeys): Row => {
    const live = api.tuiConfig.attention
    return {
      name,
      value: live.enabled && live[part] ? "on" : "off",
      values: onOff,
      set: (value) => {
        api.kv.set(noticeKeys[part], value === "on")
        applyNotices(api)
      },
    }
  }

  return createMemo((): Row[] => {
    state.looks()
    const theme = api.theme.selected
    return [
      setting("Auto-approve permissions", state.autoApprove),
      setting("Check changes against the whole project", state.projectCheck),
      setting("List the models of Venice AI", state.venice),
      picker("Model", prompt()?.name ?? "none", "model.list"),
      ...effort(),
      // The list's own message sits under this menu, so the hint row says when a pick counts.
      { ...picker("Context window", contextSummary(), "green-code.context"), note: "takes effect at the next start" },
      picker("Terminal look", lookFor(theme)?.title ?? "custom", "green-code.look"),
      saved("Mascot style", "green_code_character", mascotChoices, "Theme default"),
      saved("Brain art", "green_code_brain", { Blocks: "blocks", ASCII: "ascii", Off: "off" }, "Blocks"),
      picker("Theme", theme === "opencode" ? "standard" : theme, "theme.switch"),
      saved("Reduce motion", "animations_enabled", { on: false, off: true }, "off"),
      saved("Mascot on the start screen", "green_code_mascot", yes, "on"),
      saved("Typing area", "green_code_typing", { cable: "cable", classic: "stock" }, "cable"),
      saved("Status line", "green_code_status", yes, "on"),
      saved("Face in the prompt box", "green_code_face", yes, "on"),
      saved("One line remarks", "green_code_remarks", yes, "on"),
      saved("Attached agents", "green_code_attached", yes, "on"),
      saved("Agent colours", "green_code_agent_colours", { "colour coded": "coded", "all green": "green" }, "colour coded"),
      ...(state.servers()[browser] ? [{
        name: "Browser tools",
        value: state.starting() ? "one moment…" : state.servers()[browser].status === "connected" ? "on" : "off",
        values: onOff,
        set: (value: string) => { setBrowserTools(api, state, value).catch(() => {}) },
      }] : []),
      // With this set, the person switched titles off for every program and the look obeys that.
      ...(process.env.GREEN_CODE_NO_TITLE ? [] : [{
        ...saved("Tab title", "terminal_title_enabled", yes, "on"),
        set: () => runAndReturn(api, state, "terminal.title.toggle"),
      }]),
      picker("Agent", prompt()?.agent || "none", "agent.list"),
      picker("MCP servers", connected(state.servers()), "mcp.list"),
      saved("Show full thinking", "thinking_mode", { on: "show", off: "hide" }, "off"),
      saved("Show tool details", "tool_details_visibility", yes, "on"),
      saved("Show output of MCP tools", "generic_tool_output_visibility", yes, "off"),
      saved("Show timestamps", "timestamps", { on: "show", off: "hide" }, "off"),
      saved("Show scroll bar", "scrollbar_visible", yes, "off"),
      {
        ...saved("Side panel on wide screens", "sidebar", { on: "auto", off: "hide" }, "on"),
        set: (value) => setSidePanel(api, state, value),
      },
      saved("Wrap long lines in diffs", "diff_wrap_mode", { on: "word", off: "none" }, "on"),
      saved("File list in the diff viewer", "diff_viewer_show_file_tree", yes, "on"),
      saved("One file at a time in the diff viewer", "diff_viewer_single_patch", yes, "off"),
      saved("Diff viewer columns", "diff_viewer_view", { auto: undefined, two: "split", one: "unified" }, "auto"),
      {
        ...saved("Shorten long pastes", "paste_summary_enabled", yes, api.state.config.experimental?.disable_paste_summary ? "off" : "on"),
        set: () => runAndReturn(api, state, "app.toggle.paste_summary"),
      },
      saved("Send the file open in the editor", "file_context_enabled", yes, "on"),
      saved("List only chats of this folder", "session_directory_filter_enabled", yes, "on"),
      saved("Model and time in exported chats", "assistant_metadata_visibility", yes, "on"),
      notice("Local notifications", "notifications"),
      notice("Sounds", "sound"),
      ...brightness(),
      ...keyHints(),
      picker("Plugins", `${api.plugins.list().filter((plugin) => plugin.active).length} on`, "plugins.list"),
    ]
  })
}

const serverWords: Record<string, string> = {
  connected: "connected",
  disabled: "off",
  failed: "failed",
  needs_auth: "needs a sign-in",
  needs_client_registration: "needs to be set up",
}

// What the launcher asked for at this start, and what it will ask for next time.
function settingNow(on: boolean, saved: string) {
  const now = on ? "on" : "off"
  return saved === now ? now : `${now}, and ${saved} from the next start on`
}

function statusFacts(api: TuiPluginApi, state: State, prompt: Prompt | undefined, max: number): Fact[] {
  const servers = Object.entries(state.servers()).sort(([a], [b]) => a.localeCompare(b))
  // The program's own cloud provider carries the program's name, so it is never shown.
  const provider = prompt && prompt.providerID !== "opencode" ? ` · ${prompt.provider}` : ""
  return [
    { name: "Version", value: api.app.version },
    { name: "Signed in as", value: process.env.GREEN_CODE_USER || "not signed in" },
    { name: "Model", value: prompt ? prompt.name + provider : "none" },
    { name: "Folder", value: shortPath(api.state.path.directory || process.cwd(), homedir(), max) },
    { name: "Auto-approve", value: settingNow(process.argv.includes("--auto"), state.autoApprove.value()) },
    { name: "Project check", value: settingNow(!!process.env.GREEN_CODE_CHECK_RULE, state.projectCheck.value()) },
    { name: "Venice AI models", value: settingNow(!!process.env.GREEN_CODE_VENICE, state.venice.value()) },
    { name: "MCP servers", value: servers.map(([name, { status }]) => `${name} ${serverWords[status] ?? status}`).join(", ") || "none" },
    { name: "Settings folder", value: shortPath(settingsFolder, homedir(), max) },
  ]
}

const count = (value: number) => value.toLocaleString("en-US")

function usage(api: TuiPluginApi) {
  const id = sessionID(api)
  if (!id) return
  const messages = api.state.session.messages(id)
  const last = lastUsage(messages)
  if (!last) return
  const model = api.state.provider.find((entry) => entry.id === last.providerID)?.models[last.modelID]
  const spent = messages.reduce((sum, message) => sum + (message.role === "assistant" ? message.cost : 0), 0)
  return {
    tokens: last.tokens,
    model: model?.name ?? last.modelID,
    window: model?.limit.context || undefined,
    cost: local.includes(last.providerID) ? "local model, no cost" : `$${spent.toFixed(2)}`,
  }
}

function Facts(props: { api: TuiPluginApi; facts: Fact[]; width: number }) {
  const theme = () => props.api.theme.current
  const column = () => Math.max(...props.facts.map((fact) => fact.name.length)) + 3
  return (
    <For each={props.facts}>{(fact) => (
      <box flexDirection="row" flexShrink={0} paddingLeft={2}>
        <text fg={theme().text} width={column()} flexShrink={0} wrapMode="none"><b>{`${fact.name}:`}</b></text>
        <text fg={theme().textMuted} width={props.width - column() - 4} wrapMode="word">{clean(fact.value)}</text>
      </box>
    )}</For>
  )
}

function Usage(props: { api: TuiPluginApi; width: number }) {
  const theme = () => props.api.theme.current
  const now = createMemo(() => usage(props.api))
  const barCells = () => Math.min(50, props.width - 4 - 12)
  const share = () => (now()?.window ? now()!.tokens / now()!.window! : 0)
  const filled = () => Math.min(barCells(), Math.round(share() * barCells()))
  return (
    <Show when={now()} fallback={
      <text fg={theme().textMuted} width={props.width - 2} wrapMode="word">
        {sessionID(props.api) ? "  Nothing used yet. This chat has no answer so far." : "  No chat is open, so nothing is used yet."}
      </text>
    }>
      {(now) => (
        <>
          <text fg={theme().text} wrapMode="none"><b>{"  Context of this chat"}</b></text>
          <Show when={now().window}>
            <box flexDirection="row" height={1} flexShrink={0} paddingLeft={2}>
              <text fg={theme().primary} wrapMode="none">{"█".repeat(filled())}</text>
              <text fg={theme().border} wrapMode="none">{"░".repeat(barCells() - filled())}</text>
              <text fg={theme().text} wrapMode="none">{` ${Math.round(share() * 100)}% used`}</text>
            </box>
          </Show>
          <box height={1} flexShrink={0} />
          <Facts api={props.api} width={props.width} facts={[
            { name: "Tokens used", value: count(now().tokens) },
            { name: "Window", value: now().window ? `${count(now().window!)} tokens` : "not known" },
            { name: "Model", value: now().model },
            { name: "Cost", value: now().cost },
          ]} />
        </>
      )}
    </Show>
  )
}

function Menu(props: { api: TuiPluginApi; state: State }) {
  const { api, state } = props
  const { tab, focus, query, index } = state
  const size = useTerminalDimensions()
  const theme = () => api.theme.current
  const prompt = createMemo(() => {
    state.looks()
    return readPrompt(api) ?? configModel(api)
  })
  const all = createRows(api, state, prompt)
  const rows = createMemo(() => visible(all(), query()) as Row[])
  // The list can lose a row while the menu is open, for example with another theme.
  const pointer = () => move(index(), 0, rows().length)
  const current = () => rows()[pointer()]
  // Enter acts on the row as soon as it was chosen, by moving to it or by typing its name. Not
  // before, so that a second Enter after "/config" changes nothing.
  const chosen = () => focus() === "list" || (focus() === "search" && query() !== "")

  // The line, the tabs, the search field and the empty rows between them take 5, the hint 2.
  const height = () => Math.max(3, size().height - 7)
  const shown = createMemo((before: { start: number }) =>
    windowOf(pointer(), rows().length, height(), before.start), { start: 0 })
  const column = createMemo(() => valueColumn(size().width, all()))
  // The same for every tab and every search, so the hint row stays where it is.
  const bodyRows = () => Math.min(all().length, height()) + 2

  const change = () => {
    const row = current()
    if (row?.opens) runAndReturn(api, state, row.opens)
    else row?.set?.(nextValue(row)!)
    state.lookAgain()
  }
  const search = (text: string) => {
    state.setQuery(text)
    state.setFocus("search")
    state.setIndex(0)
  }
  const switchTab = (by: number) => {
    const next = tabs[(tabs.indexOf(tab()) + by + tabs.length) % tabs.length]
    state.setTab(next)
    state.setFocus("tabs")
  }
  const step = (by: number) => {
    if (focus() === "list" && by < 0 && pointer() === 0) return state.setFocus("search")
    if (focus() === "list") return state.setIndex(move(pointer(), by, rows().length))
    if (focus() === "search") return state.setFocus(by < 0 ? "tabs" : rows().length ? "list" : "search")
    if (by > 0 && tab() === "Config") state.setFocus("search")
  }

  // Answers whether the key was used. Escape and ctrl+c are left to the program, which closes
  // the menu and gives the keys back to the prompt box.
  const press = (key: { name: string; sequence: string; ctrl: boolean; meta: boolean; shift: boolean; super?: boolean }) => {
    state.setProblem("")
    if (key.ctrl && (key.name === "n" || key.name === "p")) return step(key.name === "n" ? 1 : -1), true
    if (key.ctrl || key.meta || key.super) return false
    const typing = tab() === "Config" && focus() === "search" && query() !== ""
    switch (key.name) {
      case "escape":
        if (tab() !== "Config" || !query()) return false
        search("")
        return true
      case "tab":
        switchTab(key.shift ? -1 : 1)
        return true
      case "left":
      case "right":
        if (!typing) switchTab(key.name === "left" ? -1 : 1)
        return true
      case "up":
      case "down":
        step(key.name === "up" ? -1 : 1)
        return true
      case "pageup":
      case "pagedown":
        if (focus() === "list") state.setIndex(move(pointer(), key.name === "pageup" ? -height() : height(), rows().length))
        return true
      case "home":
      case "end":
        if (focus() === "list") state.setIndex(key.name === "home" ? 0 : move(rows().length, 0, rows().length))
        return true
      case "return":
      case "space":
        if (tab() !== "Config") return true
        if (key.name === "space" && typing) search(query() + " ")
        else if (chosen()) change()
        else step(1)
        return true
      case "backspace":
        if (tab() === "Config") search([...query()].slice(0, -1).join(""))
        return true
    }
    if (tab() !== "Config" || !key.sequence || /\p{C}/u.test(key.sequence)) return false
    search(query() + key.sequence)
    return true
  }
  // Last in line, so everything else that listens for keys still hears them.
  onCleanup(api.keymap.intercept("key", ({ event, consume }) => { if (press(event)) consume() }, { priority: -1 }))

  const hint = () => {
    const out = tab() === "Config" && query() ? "esc to clear" : "esc to go back"
    if (tab() !== "Config") return ["←/→ to switch tabs", out]
    if (focus() === "tabs") return ["↓ to navigate", "←/→ to switch tabs", out]
    if (!chosen()) return ["↓ to navigate", "↑ to switch tabs", out]
    const row = current()
    if (!row) return [out]
    const act = row.opens ? "enter to open" : "enter to change"
    return [focus() === "list" ? "↑↓ to navigate" : "↓ to navigate", act, out, ...(row.note ? [row.note] : [])]
  }

  const Tab = (tabProps: { name: (typeof tabs)[number] }) => {
    const active = () => tab() === tabProps.name
    const back = () => (focus() === "tabs" ? theme().primary : theme().text)
    return (
      <text fg={active() ? theme().background : theme().text} bg={active() ? back() : "transparent"} wrapMode="none">
        <Show when={active()} fallback={` ${tabProps.name} `}><b>{` ${tabProps.name} `}</b></Show>
      </text>
    )
  }

  const Setting = (rowProps: { row: Row; at: number }) => {
    const pointed = () => rowProps.at === pointer()
    const lit = () => pointed() && chosen()
    return (
      <box flexDirection="row" height={1} flexShrink={0}>
        <text width={4} flexShrink={0} fg={lit() ? theme().primary : theme().textMuted}>{pointed() ? "  ❯ " : "    "}</text>
        <text width={column() - 4} flexShrink={0} fg={lit() ? theme().primary : theme().text} wrapMode="none">
          {fit(rowProps.row.name, nameRoom(column()))}
        </text>
        <text fg={lit() ? theme().primary : theme().textMuted} wrapMode="none">
          {fit(rowProps.row.value, size().width - column() - 2)}
        </text>
      </box>
    )
  }

  const More = (moreProps: { text: string }) => (
    <text fg={theme().textMuted} flexShrink={0} wrapMode="none">{`    ${moreProps.text}`}</text>
  )

  return (
    // Over the whole screen, like the menu this one is modelled on. The program's frame for
    // dialogs is narrower, centred, and starts a quarter down the screen. Whole rows only: left
    // with half a row, the frame goes one down and this box does not follow it back up.
    <box position="absolute" alignSelf="center" top={-Math.round(size().height / 4)} width={size().width} height={size().height}
      flexDirection="column" backgroundColor={theme().background}>
      <text fg={theme().text} flexShrink={0} wrapMode="none">{"▔".repeat(size().width)}</text>
      <box flexDirection="row" height={1} flexShrink={0} paddingLeft={2} gap={1}>
        <text fg={theme().text} wrapMode="none"><b>Settings</b></text>
        <For each={tabs}>{(name) => <Tab name={name} />}</For>
      </box>
      <box height={1} flexShrink={0} />
      <box height={bodyRows()} flexShrink={0} flexDirection="column">
        <Show when={tab() === "Config"}>
          <box flexDirection="row" height={1} flexShrink={0} paddingLeft={2}>
            <text fg={theme().accent} width={2} flexShrink={0}>{"⌕"}</text>
            <Show when={query()} fallback={<text fg={theme().textMuted} wrapMode="none">Search settings…</text>}>
              <text fg={theme().text} wrapMode="none">{query()}</text>
              <Show when={focus() === "search"}><text bg={theme().text}>{" "}</text></Show>
            </Show>
          </box>
          <box height={1} flexShrink={0} />
          <Show when={shown().start > 0}><More text={`↑ ${shown().start} more`} /></Show>
          <Index each={rows().slice(shown().start, shown().end)}>
            {(row, at) => <Setting row={row()} at={shown().start + at} />}
          </Index>
          <Show when={shown().more > 0}><More text={`↓ ${shown().more} more`} /></Show>
          <Show when={rows().length === 0}><More text={fit(`No setting has "${query()}" in its name.`, size().width - 6)} /></Show>
        </Show>
        <Show when={tab() === "Status"}>
          <Facts api={api} width={size().width} facts={statusFacts(api, state, prompt(), size().width - 24)} />
        </Show>
        <Show when={tab() === "Usage"}><Usage api={api} width={size().width} /></Show>
      </box>
      <box height={1} flexShrink={0} />
      <text fg={state.problem() ? theme().error : theme().textMuted} flexShrink={0} wrapMode="none">
        {`  ${hintRow(state.problem() ? [state.problem()] : hint(), size().width - 4)}`}
      </text>
    </box>
  )
}

export default {
  id: "green-code-config",
  async tui(api) {
    const state = createRoot((dispose) => {
      api.lifecycle.onDispose(dispose)
      return createState(api)
    })
    applyNotices(api)
    guardEffort(api, state)
    // The engine's command for its model list, taken over: its key, its place in the list of
    // commands and the word /models now open the one screen. Giving it back for a moment is how
    // the engine's own list is still reached, by a command of its own and when the screen cannot work.
    // The engine registers its commands again when a model is picked, and the newest of two with
    // one name wins. The priority keeps this one in front for good.
    let giveBack = () => {}
    const plainList = () => {
      giveBack()
      api.ui.dialog.clear()
      api.keymap.dispatchCommand("model.list")
      takeModelList()
    }
    const takeModelList = () => {
      giveBack = api.keymap.registerLayer({
        priority: 1,
        commands: [{
          namespace: "palette",
          name: "model.list",
          title: "Switch model",
          desc: "Model, window and effort on one screen",
          category: "Agent",
          slashName: "models",
          slashAliases: ["mo", "model"],
          run: () => {
            api.ui.dialog.replace(() => <Pick api={api} state={state} plain={plainList} />)
            // The frame behind the box, as wide as the box at its widest.
            api.ui.dialog.setSize("large")
          },
        }],
      })
    }
    takeModelList()
    api.keymap.registerLayer({
      commands: [{
        namespace: "palette",
        name: "green-code.look",
        title: "Terminal look",
        desc: "Choose a terminal theme and its matching mascot",
        category: "green-code",
        slashName: "look",
        run: () => openLook(api),
      }, {
        namespace: "palette",
        name: "green-code.config",
        title: "Settings",
        desc: "Change how green-code looks and works",
        category: "green-code",
        slashName: "config",
        slashAliases: ["settings"],
        run: () => {
          state.reset()
          openMenu(api, state)
        },
      }, {
        namespace: "palette",
        name: "green-code.effort",
        title: "Effort",
        desc: "How much the model thinks before it answers",
        category: "green-code",
        slashName: "effort",
        run: () => openEffort(api, state),
      }, {
        namespace: "palette",
        name: "green-code.models",
        title: "Plain model list",
        desc: "The list of models alone, without windows and effort",
        category: "green-code",
        slashName: "modellist",
        run: plainList,
      }],
    })
  },
} satisfies TuiPluginModule
