import { readFileSync } from "node:fs"
import { clean, parseProjectCheck, readSetting, saveSetting } from "./config-state.mjs"

const label = /^[0-9]{1,4}k$/
const tokens = (size) => `${size.toLocaleString("en-US")} tokens`

function savedLabel(text) {
  const first = text.split("\n", 1)[0]
  return label.test(first) ? first : "default"
}

// /config shows the saved choice even if this server does not offer it.
export function contextSummary() {
  const value = savedLabel(readSetting("context"))
  return value === "default" ? value : tokens(Number(value.slice(0, -1)) * 1024)
}

// One line a row is all the list shows. The README has the long form.
const descriptions = {
  default: "The window green-code uses unless you pick another. No reload.",
  less: "Same model, tidied up sooner. Turns stay quick. No reload.",
  more: "Same model, more room. A full window reads slower. No reload.",
  copy: "More room, slower answers. Reloads the model on every switch.",
}

function windowSize(model) {
  const digits = clean(String(model?.limit?.context ?? ""))
  return /^[0-9]+$/.test(digits) ? Number(digits) : undefined
}

// The launcher hands a picked window to the engine as the config's model, so the engine's own
// idea of the default is the pick. The file the launcher wrote still names the model itself.
export function defaultModel(config, provider, file = process.env.OPENCODE_CONFIG) {
  try {
    const saved = JSON.parse(readFileSync(file, "utf8")).model
    if (typeof saved === "string" && saved.includes("/")) return saved
  } catch {
    // No such file, or not ours to read: the engine's config is all there is.
  }
  const named = config.model ?? ""
  const [providerID, ...rest] = named.split("/")
  const plain = rest.join("/").replace(/-[0-9]{1,4}k$/, "")
  const models = provider.find((entry) => entry.id === providerID)?.models ?? {}
  return models[plain] ? `${providerID}/${plain}` : named
}

function windowRows({ provider, config }) {
  const [providerID, ...rest] = defaultModel(config, provider).split("/")
  const name = rest.join("/")
  const models = provider.find((entry) => entry.id === providerID)?.models ?? {}
  const base = windowSize(models[name])
  if (base === undefined) return []
  const windows = [{ value: "default", size: base, description: descriptions.default }]
  for (const [id, model] of Object.entries(models)) {
    if (!id.startsWith(name + "-")) continue
    const value = id.slice(name.length + 1)
    if (!label.test(value)) continue
    const size = windowSize(model)
    if (size === undefined) continue
    // The key names the entry. api.id is the name actually requested from the server.
    const own = model.api?.id ? model.api.id !== id : size < base
    const kind = !own ? "copy" : size < base ? "less" : "more"
    windows.push({ value, size, description: descriptions[kind] })
  }
  return windows.sort((a, b) => a.size - b.size)
}

export function contextChoices(state, context = readSetting("context"), projectCheck = readSetting("project-check")) {
  const windows = windowRows(state)
  const saved = savedLabel(context)
  const current = windows.some((row) => row.value === saved) ? saved : "default"
  const check = parseProjectCheck(projectCheck)
  const options = windows.map(({ size, value, description }) => ({
    value, description, title: tokens(size) + (value === "default" ? " (default)" : ""),
  }))
  options.push({
    value: "project-check",
    title: `Project check (friendlyfire): ${check}`,
    description: "Whole-project check after edits. Adds 20 s or more.",
  })

  function pick(value) {
    if (value === "project-check") {
      const next = check === "on" ? "off" : "on"
      saveSetting("project-check", next)
      return `Project check: ${next} from the next start.`
    }
    const row = windows.find((row) => row.value === value)
    saveSetting("context", row.value === "default" ? null : row.value)
    return `Context: ${tokens(row.size)} from the next start. This chat keeps its window.`
  }
  return { current, options, pick }
}
