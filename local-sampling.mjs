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

// The guard against a model that runs in a circle counts in the file beside this one. Should an
// update be caught half way and that file be missing, this one must still load: it is what keeps
// the notes from a hosted model. The guard is then off until the file is there.
const guard = await import("./loop-guard.mjs").catch(() => null)

export default {
  id: "green-code-local-sampling",
  async server({ client } = {}) {
    // How the last answer of each chat ended, and the chats that a subagent works in.
    const ended = new Map()
    const below = new Set()
    const inRun = process.env.GREEN_CODE_RUN === String(process.pid)
    // The guard's count of the request each chat is working on, and the chats it stopped.
    const turns = new Map()
    const stopped = new Set()
    const turnOf = (chat) => {
      if (!turns.has(chat)) turns.set(chat, guard.newTurn())
      return turns.get(chat)
    }
    // Like the notice of a cut answer: one line on the error output, only in a run of ours, and
    // not for the chat of a subagent, whose end is not the end of the run.
    const say = (chat, line) => {
      if (inRun && !below.has(chat)) writeSync(2, line + "\n")
    }
    // Stop the model in this chat, once. The reason also goes into the chat, where the next
    // request reads it and a person at the full screen sees it.
    const stop = async (chat, name) => {
      if (stopped.has(chat)) return
      stopped.add(chat)
      // The answer before may have been cut off with its command whole. The run ends for the
      // guard's reason, and says only that.
      ended.delete(chat)
      const line = guard.lines[name]
      say(chat, line)
      try {
        await client.session.abort({ path: { id: chat } })
        await client.session.prompt({ path: { id: chat }, body: { noReply: true, parts: [{ type: "text", text: line }] } })
      } catch {
        // An engine that cannot do this still does not get the command: see below.
      }
    }
    // The answers whose thinking ran in a circle. The engine still hands over the last pieces of
    // a stopped answer after it ended the request, and those must not stop the model again.
    const circled = new Set()
    // What the guard makes of the engine's news. The chat, when the model's thinking runs in a circle.
    const circles = (event) => {
      const { info, part, sessionID, messageID, partID, field, delta } = event.properties ?? {}
      let chat, answer, found
      if (event.type === "message.updated" && info?.role === "assistant") {
        guard.step(turnOf(info.sessionID), info.id)
      } else if (event.type === "message.part.updated" && part?.type === "reasoning" && typeof part.text === "string") {
        ;[chat, answer] = [part.sessionID, part.messageID]
        found = !circled.has(answer) && guard.thinkingIs(turnOf(chat), part.id, part.text)
      } else if (event.type === "message.part.delta" && field === "text" && typeof delta === "string") {
        ;[chat, answer] = [sessionID, messageID]
        found = !circled.has(answer) && guard.isThinking(turnOf(chat), partID) && guard.thinkingMore(turnOf(chat), partID, delta)
      }
      if (!found) return false
      circled.add(answer)
      return chat
    }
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
          // The request is over, and the next one starts its own count.
          turns.delete(chat)
          stopped.delete(chat)
          if (inRun && cut && !below.has(chat)) writeSync(2, cutNotice + "\n")
        }
        const chat = guard && event ? circles(event) : false
        if (chat) await stop(chat, "thinking")
      },
      // Before a command of the model runs. An error here is what the model reads in its place.
      "tool.execute.before": async ({ tool, sessionID, callID }, output) => {
        if (!guard) return
        const verdict = guard.before(turnOf(sessionID), { id: callID, tool, args: output?.args })
        if (verdict.end) {
          await stop(sessionID, verdict.end)
          throw new Error(guard.lines[verdict.end])
        }
        if (verdict.line) say(sessionID, verdict.line)
        if (verdict.refuse) throw new Error(verdict.refuse)
      },
      // After it ran: a note of the guard goes under the result that the model reads.
      "tool.execute.after": async ({ sessionID, callID }, output) => {
        if (!guard) return
        const note = guard.after(turnOf(sessionID), { id: callID, output: output?.output })
        if (note && typeof output?.output === "string") output.output += (output.output.endsWith("\n") ? "\n" : "\n\n") + note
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
