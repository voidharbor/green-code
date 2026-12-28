import { writeSync } from "node:fs"
import { join, resolve } from "node:path"

// green-code's own models: Ollama on this computer, or the model server the person is signed in to.
const ours = ["ollama", "deepthought"]

// The engine puts every instruction file into the system text as this line with the file's path,
// and the file's text after it.
const header = "Instructions from: "
// How the text begins that "green-code import" writes about the person's Claude memory notes.
const notesTitle = "# Notes from Claude Code"

// The files that tell the model about those notes: the one the imported kit loads, and the index
// when green-code names one.
function memoryFiles(env) {
  return [env.OPENCODE_CONFIG_DIR && join(env.OPENCODE_CONFIG_DIR, "memory.md"), env.GREEN_CODE_MEMORY]
    .filter(Boolean)
    .map((file) => resolve(file))
}

// A block runs from its line with the path to the next such line, or to the end of the text. So
// when the notes are the last file, whatever the engine put after them in the same text goes too.
function withoutMemory(text, files) {
  const blocks = text.split(/^(?=Instructions from: )/m)
  const kept = blocks.filter((block) => {
    if (!block.startsWith(header)) return true
    const end = block.indexOf("\n")
    const path = block.slice(header.length, end < 0 ? undefined : end)
    const body = end < 0 ? "" : block.slice(end + 1)
    return !files.includes(resolve(path)) && !body.startsWith(notesTitle)
  })
  // The last net, for an engine that writes the line with the path another way: from the
  // title of the notes to the next file or the end.
  return kept.map((block) => {
    const at = block.search(/^# Notes from Claude Code/m)
    return at < 0 ? block : block.slice(0, at)
  }).join("")
}

// The engine ends a turn whose answer ran into a size limit as if the work were finished. A
// program that started the run would see a normal end, so the run says it in this one line.
const cutNotice =
  "The last answer was cut off at its size limit, so this run ended before the work was finished. Ask again for what is left, in smaller steps."

export default {
  id: "green-code-local-sampling",
  async server() {
    // How the last answer of each chat ended, and the chats that a subagent works in.
    const ended = new Map()
    const below = new Set()
    const inRun = process.env.GREEN_CODE_RUN === String(process.pid)
    return {
      event: async ({ event }) => {
        const info = event?.properties?.info
        if (event?.type === "session.created" || event?.type === "session.updated") {
          if (info?.parentID) below.add(info.id)
        } else if (event?.type === "message.updated") {
          // A cut answer that still holds a whole tool call does not end the turn. The answer
          // after it is then the last one.
          if (info?.role === "assistant" && info.finish) ended.set(info.sessionID, info.finish)
        } else if (event?.type === "session.idle") {
          const chat = event.properties?.sessionID
          const cut = ended.get(chat) === "length"
          ended.delete(chat)
          if (inRun && cut && !below.has(chat)) writeSync(2, cutNotice + "\n")
        }
      },
      "chat.params": async ({ model }, params) => {
        if (ours.includes(model.providerID)) {
          // Ollama's compatible endpoint needs these model settings on each request.
          params.temperature = 0.7
          params.topP = 0.8
        }
      },
      // A model that is not ours runs at a hosted service. The notes hold private things about the
      // person, so such a model is not told that they exist or where they are. Only a model that
      // is known to be ours gets them: when the engine names no model, they stay here.
      "experimental.chat.system.transform": async (input, output) => {
        const model = input?.model
        if (!Array.isArray(output?.system) || (model && ours.includes(model.providerID))) return
        const files = memoryFiles(process.env)
        // In place: the engine goes on with the list it handed over.
        output.system.forEach((text, place) => {
          if (typeof text === "string") output.system[place] = withoutMemory(text, files)
        })
      },
    }
  },
}
