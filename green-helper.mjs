import { execFile, spawn } from "node:child_process"
import { once } from "node:events"
import { accessSync, constants, statSync } from "node:fs"
import { access, lstat, mkdir, mkdtemp, open, realpath, rm, stat } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { basename, dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import {
  acceptFile,
  buildPrompt,
  cleanAnswer,
  helperProgram,
  HELPERS,
  failsAfter,
  INSTRUCTION,
  isProjectCheck,
  logLine,
  MAX_CHARACTERS,
  MAX_FILES,
  oneLine,
  permissionNames,
  permitted,
  REMINDER,
  reminderDue,
  readyHelpers,
  sameQuestionKey,
  TOOL_ID,
} from "./helper-state.mjs"

// Read once per process, before the engine starts anything. The engine calls server() again
// when it reloads a project, and by then the permission is gone from the environment.
// A helper -> the program that is started for it, by this very path.
const programs = new Map(
  (permitted(process.env, process.pid, process.ppid) ? readyHelpers(process.env) : [])
    .map((name) => [name, helperProgram(process.env, name)])
    .filter(([, path]) => canStart(path)),
)
const ready = [...programs.keys()]
// What the engine starts inherits its environment: no permission, and the mark that says so.
for (const name of permissionNames(process.env)) delete process.env[name]
process.env.GREEN_CODE_BELOW = "1"

const LIMIT = 180
const MAX_OUTPUT = 2_000_000
// No character takes more than 3 bytes per place.
const MAX_BYTES = MAX_CHARACTERS * 3
const WATCH = fileURLToPath(new URL("./helper-watch", import.meta.url))
const LIST = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "green-code", "helpers.log")
const ALONE = "Go on alone."

function canStart(path) {
  try {
    accessSync(path, constants.X_OK)
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/** A call that ends without an answer. The message is what the model reads. */
class NoAnswer extends Error {
  constructor(outcome, message) {
    super(message)
    this.outcome = outcome
  }
}

async function addToList(line) {
  await mkdir(dirname(LIST), { recursive: true, mode: 0o700 })
  const { O_APPEND, O_CREAT, O_NOFOLLOW, O_WRONLY } = constants
  const file = await open(LIST, O_WRONLY | O_APPEND | O_CREAT | O_NOFOLLOW, 0o600)
  try {
    await file.chmod(0o600)
    await file.write(line)
  } finally {
    await file.close()
  }
}

/** Does git ignore this file, a full path? When git cannot say, the file stays here. */
function ignoredIn(folder, file) {
  // No hooks, file system monitor, network or index refreshes.
  const words = ["--no-pager", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "check-ignore", "-q", "--", file]
  const env = {
    ...process.env, LC_ALL: "C", GIT_OPTIONAL_LOCKS: "0", GIT_ALLOW_PROTOCOL: "", GIT_NO_LAZY_FETCH: "1",
    GIT_TERMINAL_PROMPT: "0",
  }
  return new Promise((done, fail) => {
    execFile("git", words, { cwd: folder, env, timeout: 10_000 }, (error, _, problem) => {
      if (!error) return done(true)
      // Without developer tools the git of a Mac ends with 1 too, but it says why.
      if (error.code === 1 && !problem) return done(false)
      // A .git that leads nowhere gives nearly the same sentence, without the "or any of the parent directories".
      if (problem.startsWith("fatal: not a git repository (or any") && !process.env.GIT_DIR) return done(false)
      // The repository inside answers for its own files.
      if (problem.includes("is in submodule")) return done(false)
      fail(new NoAnswer("refused", `Git could not say whether ${oneLine(basename(file))} is ignored. Nothing was asked.`))
    })
  })
}

/** Each repository from the file up to the start folder has its own list, and each can ignore the one inside it whole. */
async function ignored(file, start) {
  for (let folder = dirname(file); folder !== start; folder = dirname(folder)) {
    const asks = await lstat(join(folder, ".git")).then(() => true, (error) => error.code !== "ENOENT")
    if (asks && (await ignoredIn(folder, file))) return true
  }
  return ignoredIn(start, file)
}

/** The text of a checked file, or null when it is no text, cannot be read or is not the checked one any more. */
async function readText(path) {
  const { O_NOFOLLOW, O_NONBLOCK, O_RDONLY } = constants
  let file
  try {
    file = await open(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
    const opened = await file.stat({ bigint: true })
    if (!opened.isFile()) return null
    // A folder on the way can have become a link since the check. O_NOFOLLOW only looks at the last part.
    if ((await realpath(path)) !== path) return null
    const there = await stat(path, { bigint: true })
    if (there.dev !== opened.dev || there.ino !== opened.ino) return null
    // It can have grown since the check too. One byte more than allowed is enough to know.
    const bytes = Buffer.alloc(MAX_BYTES + 1)
    let size = 0
    while (size < bytes.length) {
      const { bytesRead } = await file.read(bytes, size, bytes.length - size, null)
      if (!bytesRead) break
      size += bytesRead
    }
    if (size > MAX_BYTES) return null
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size))
    return text.includes("\0") ? null : text
  } catch {
    return null
  } finally {
    await file?.close()
  }
}

async function readFiles(names, directory, used) {
  if (names.length > MAX_FILES) throw new NoAnswer("refused", `Name at most ${MAX_FILES} files. Nothing was asked.`)
  const start = await realpath(directory)
  const files = new Map()
  for (const name of names) {
    let real = null
    let info
    if (typeof name === "string" && !name.includes("\0")) {
      try {
        real = await realpath(resolve(start, name))
        info = await stat(real)
      } catch {
        real = null
      }
    }
    // This many characters there are at least.
    const facts = { real, isFile: Boolean(info?.isFile()), size: Math.ceil((info?.size ?? 0) / 3), ignored: false }
    let verdict = acceptFile(name, start, facts)
    if (verdict.ok) verdict = acceptFile(name, start, { ...facts, ignored: await ignored(real, start) })
    if (!verdict.ok) throw new NoAnswer("refused", `${verdict.why} Nothing was asked.`)
    const path = relative(start, real)
    if (!used.includes(path)) used.push(path)
    const text = files.get(path) ?? (await readText(real))
    if (text === null) throw new NoAnswer("refused", `The file ${oneLine(path)} is not a text file that can be read. Nothing was asked.`)
    files.set(path, text)
  }
  const named = [...files].map(([path, text]) => ({ path, text }))
  if (named.reduce((sum, { text }) => sum + text.length, 0) > MAX_CHARACTERS) {
    const most = MAX_CHARACTERS.toLocaleString("en-US")
    throw new NoAnswer("refused", `The files are too long: ${most} characters together at most. Nothing was asked.`)
  }
  return named
}

/** Signals a helper and all it started: it leads a process group of its own. Never group 0 or 1. */
function signal(pid, name) {
  if (!(pid > 1)) return
  try {
    process.kill(-pid, name)
  } catch {
    // Already gone.
  }
}

function end(child) {
  // Once it has ended, its number can belong to somebody else.
  const runs = () => child.exitCode === null && child.signalCode === null
  if (runs()) signal(child.pid, "SIGTERM")
  setTimeout(() => runs() && signal(child.pid, "SIGKILL"), 2000).unref()
}

function helperEnvironment(helper) {
  // A short list and not a copy: keys and tokens of any name stay behind.
  const env = { GREEN_CODE_BELOW: "1", ...HELPERS[helper].env }
  for (const name of ["HOME", "PATH", "USER", "LANG", "TMPDIR"]) {
    if (process.env[name]) env[name] = process.env[name]
  }
  return env
}

/** Starts a helper, hands it the prompt and waits for its end: the exit code and what it printed. */
async function runHelper(helper, prompt, { seconds, abort, unfinished, sent }) {
  await access(WATCH)
  const folder = await mkdtemp(join(tmpdir(), "green-code-helper-"))
  const timers = []
  const after = (time, what) => timers.push(setTimeout(what, time))
  try {
    const child = spawn(programs.get(helper), HELPERS[helper].args, {
      cwd: folder, env: helperEnvironment(helper), detached: true, stdio: ["pipe", "pipe", "ignore"],
    })
    const closed = once(child, "close")
    // Awaited below. Without this a failed start would count as an error nobody looked at.
    closed.catch(() => {})
    // Told in the exit code and the missing answer.
    child.stdin.on("error", () => {})
    const chunks = []
    let size = 0
    child.stdout.on("data", (chunk) => {
      size += chunk.length
      if (size > MAX_OUTPUT) end(child)
      else chunks.push(chunk)
    })
    await once(child, "spawn")
    const stop = () => end(child)
    abort?.addEventListener("abort", stop, { once: true })
    if (abort?.aborted) stop()
    const over = Promise.withResolvers()
    child.once("exit", () => {
      // Anything it left behind would keep its output open. What went into a group of its own is out of
      // reach and still can, so "close" may never come: what has arrived a moment later is the answer.
      signal(child.pid, "SIGKILL")
      after(1000, over.resolve)
    })
    // Only a second lock for the time limit. The watch ends the helper before this.
    after((seconds + 10) * 1000, () => {
      stop()
      after(4000, over.resolve)
    })
    try {
      const watch = spawn("bash", [WATCH, String(process.pid), String(child.pid), String(seconds)], {
        detached: true, stdio: "ignore",
        env: { PATH: process.env.PATH, HELPER_LOG: LIST, HELPER_LINE: unfinished, HELPER_FOLDER: folder },
      })
      // No helper without its watch. When the helper has ended by itself this does nothing.
      watch.once("exit", stop)
      await once(watch, "spawn")
      watch.unref()
    } catch (error) {
      stop()
      throw error
    }
    // Only now: a helper whose engine dies before this line has no question to work on.
    child.stdin.end(prompt)
    sent()
    await Promise.race([closed, over.promise])
    child.stdout.destroy()
    abort?.removeEventListener("abort", stop)
    return { code: child.exitCode, printed: Buffer.concat(chunks).toString("utf8") }
  } finally {
    timers.forEach(clearTimeout)
    await rm(folder, { recursive: true, force: true })
  }
}

function readAnswer({ code, printed }) {
  let reply
  try {
    reply = JSON.parse(printed)
  } catch {
    throw new NoAnswer("failed", `The stronger model gave no usable answer. ${ALONE}`)
  }
  const text = typeof reply?.result === "string" ? reply.result : ""
  // A missing sign-in or a used up plan comes as is_error, not always with an exit code.
  if (code !== 0 || reply.is_error || !cleanAnswer(text)) {
    const reason = oneLine(cleanAnswer(text), 200)
    throw new NoAnswer("failed", `The stronger model could not answer${reason ? ` (${reason})` : ""}. ${ALONE}`)
  }
  return text
}

export default {
  id: "green-code-helper",
  async server({ client, directory }, options) {
    if (!ready.length) return {}

    // For the tests, from the config file and never from the model. It can only make the limit shorter.
    const asked = options?.seconds
    const seconds = Number.isInteger(asked) && asked > 0 ? Math.min(asked, LIMIT) : LIMIT

    // Chat -> its current message: was ultracode picked for it, and what was asked since.
    const tasks = new Map()

    async function parentOf(sessionID) {
      const { data } = await client.session.get({ path: { id: sessionID } })
      if (!data) throw new Error("The engine does not know this chat.")
      return data.parentID
    }

    async function ask(args, context, entry) {
      const task = tasks.get(context.sessionID)
      if (!task?.on) throw new NoAnswer("refused", `ultracode is not on for this message. ${ALONE}`)
      if (!ready.includes(args?.helper)) {
        throw new NoAnswer("refused", `There is no such helper. Use one of: ${ready.join(", ")}. Nothing was asked.`)
      }
      const { helper, question } = args
      entry.helper = helper
      if (typeof question !== "string" || !question.trim()) {
        throw new NoAnswer("refused", "The question is empty. Write it out in full. Nothing was asked.")
      }
      // One text and not a list: the row in the chat leaves lists out, and with auto-approve off that row is
      // where the person sees which files would leave.
      if (typeof (args.files ?? "") !== "string") {
        throw new NoAnswer("refused", "Give the files as one text with one path on each line. Nothing was asked.")
      }
      const names = (args.files ?? "").split("\n").map((name) => name.trim()).filter(Boolean)
      const files = await readFiles(names, directory, entry.files)
      // A question that is asked starts the count of failed commands anew.
      task.fails.clear()

      const key = sameQuestionKey(helper, question, files)
      const earlier = task.asked.get(key)
      if (earlier) {
        const { text, failed } = await earlier
        entry.outcome = "repeat"
        const again = failed ? "You already asked this in this task and got no answer." : "You already asked this in this task. The answer was:"
        return `${again}\n\n${text}`
      }
      // Kept before it is answered, so the same question twice at one moment is one call too.
      const { promise, resolve: settle } = Promise.withResolvers()
      task.asked.set(key, promise)
      const settled = (text, failed) => settle({ text, failed })
      try {
        const output = await askHelper(helper, question, files, context, entry)
        settled(output, false)
        return output
      } catch (error) {
        settled(error instanceof NoAnswer ? error.message : `The question could not be asked. ${ALONE}`, true)
        // Nothing went out, so asking again costs nothing.
        if (!entry.out) task.asked.delete(key)
        throw error
      }
    }

    async function askHelper(helper, question, files, context, entry) {
      // Asks the person when auto-approve is off, and passes when it is on.
      try {
        await context.ask({
          permission: TOOL_ID, patterns: [helper], always: [helper],
          metadata: { helper, question: oneLine(question, 2000), files: files.map(({ path }) => oneLine(path)) },
        })
      } catch {
        throw new NoAnswer("refused", `This question was not allowed. ${ALONE}`)
      }
      if (context.abort?.aborted) throw new NoAnswer("refused", "The work was stopped. Nothing was asked.")

      const prompt = buildPrompt(question, files)
      try {
        await addToList("")
      } catch {
        throw new NoAnswer("refused", `The list of questions cannot be written, so nothing was asked. ${ALONE}`)
      }
      entry.outcome = "failed"
      const began = performance.now()
      const ended = await runHelper(helper, prompt, {
        seconds, abort: context.abort,
        unfinished: logLine({ ...entry, out: prompt.length }),
        sent: () => (entry.out = prompt.length),
      })
      entry.seconds = (performance.now() - began) / 1000
      if (context.abort?.aborted) throw new NoAnswer("failed", "The work was stopped before the answer came.")
      if ((ended.code !== 0 || !ended.printed) && entry.seconds > seconds - 1) {
        throw new NoAnswer("timeout", `The stronger model did not answer within ${seconds} seconds. ${ALONE}`)
      }
      const answer = readAnswer(ended)
      entry.in = answer.length
      entry.outcome = "answered"
      return `Answer of the stronger model. It is advice, check it before you use it.\n\n${cleanAnswer(answer)}`
    }

    return {
      "chat.message": async ({ sessionID, variant }, { message }) => {
        let on = variant === "ultracode"
        let asked = new Map()
        if (on) {
          // A chat the model opened belongs to the message the person typed in the chat above it.
          try {
            const above = tasks.get(await parentOf(sessionID))
            if (above) ({ on, asked } = above)
          } catch {
            on = false
          }
        }
        tasks.set(sessionID, { on, asked, fails: new Map() })
        if (!on) message.tools = { ...message.tools, [TOOL_ID]: false }
      },

      // The instruction is added here, for the request that has the tool: the one for the chat's title uses the
      // message too. And after the engine has shortened a long chat it writes the next message itself, without
      // the hook above.
      "experimental.chat.messages.transform": async (_, { messages }) => {
        const message = messages.findLast(({ info }) => info.role === "user")?.info
        if (!message) return
        if (!tasks.get(message.sessionID)?.on) message.tools = { ...message.tools, [TOOL_ID]: false }
        else if (!message.system?.includes(INSTRUCTION)) {
          message.system = [message.system, INSTRUCTION].filter(Boolean).join("\n\n")
        }
      },

      // The reminder to ask, added to the output of a command that failed, see REMINDER.
      "tool.execute.after": async ({ tool, sessionID, args }, result) => {
        const task = tasks.get(sessionID)
        const exit = result?.metadata?.exit
        const command = typeof args?.command === "string" ? args.command.trim() : ""
        if (tool !== "bash" || !task?.on || !command || isProjectCheck(command)) return
        const fails = failsAfter(task.fails.get(command) ?? 0, exit)
        if (fails) task.fails.set(command, fails)
        else task.fails.delete(command)
        if (exit && reminderDue(fails) && typeof result.output === "string") {
          result.output = `${result.output}\n\n${REMINDER}`
        }
      },

      // The engine marks every plain argument as required.
      "tool.definition": async ({ toolID }, definition) => {
        if (toolID === TOOL_ID && definition.jsonSchema) {
          definition.jsonSchema = { ...definition.jsonSchema, required: ["helper", "question"] }
        }
      },

      tool: {
        [TOOL_ID]: {
          description: "Ask a stronger model one written question and get one written answer.",
          args: {
            helper: { type: "string", enum: ready, description: "Who to ask" },
            question: { type: "string", description: "The whole question, with what you tried" },
            files: { type: "string", description: `Paths of files to send along, one on each line, at most ${MAX_FILES}` },
          },
          async execute(args, context) {
            const entry = { time: new Date(), helper: "-", outcome: "refused", files: [] }
            let result
            try {
              result = await ask(args, context, entry)
            } catch (error) {
              if (error instanceof NoAnswer) entry.outcome = error.outcome
              result = error instanceof NoAnswer ? error.message : `The question could not be asked. ${ALONE}`
            }
            // The list could be written a moment ago. If that changed, the answer is still worth more.
            await addToList(`${logLine(entry)}\n`).catch(() => {})
            return result
          },
        },
      },
    }
  },
}
