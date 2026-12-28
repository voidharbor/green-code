// A model can run in a circle: the same command again and again, step after step without an
// end, or the same thought over and over. Nothing in the engine stops that. This file counts
// what one request does and says when to tell the model, when to leave a command out and when
// to stop. It only counts: local-sampling.mjs is what acts on it.
//
// The numbers come from the recorded jobs of the benchmark. No job that passed went near a
// note's number except by coming out of a circle, and the stops sit well above those.

export const limits = {
  // The same command with the same result, in a row: a note under this one, the request ends at that one.
  sameResult: { note: 3, end: 10 },
  // The same command in a row, whatever it gave.
  sameCommand: { note: 6, end: 20 },
  // Steps of one request: a note, then no more commands, then a few steps to answer in text.
  steps: { note: 120, most: 150, grace: 3 },
  // Thinking: this many times the same block of at most so many lines, back to back. A block
  // shorter than this many characters is no thought.
  thinking: { repeats: 8, block: 8, least: 20 },
}

const words = ["zero", "first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"]
const { sameResult, sameCommand, steps, thinking } = limits

// What is said when the model is stopped: on the error output of a run, and in the chat.
export const lines = {
  sameResult: `green-code stopped the model: the same command gave the same result ${sameResult.end} times in a row. The work is not finished.`,
  sameCommand: `green-code stopped the model: it ran the same command ${sameCommand.end} times in a row. The work is not finished.`,
  steps: `green-code stopped running commands: the model reached the limit of ${steps.most} steps for one request. Ask again for what is left.`,
  stepsOver: `green-code stopped the model: it went on asking for commands after the limit of ${steps.most} steps. The work is not finished.`,
  thinking: `green-code stopped the model: its thinking repeated the same lines ${thinking.repeats} times in a row. The work is not finished.`,
}

// What the model reads, under a result or in place of one.
const notes = {
  sameResult:
    `green-code: this is the ${words[sameResult.note]} time in a row that this exact command gave this exact result. ` +
    `Running it again will not change it, and it will not be run a ${words[sameResult.note + 1]} time. ` +
    "Use the result you have, or do something different.",
  refused:
    `green-code did not run this command: it ran ${sameResult.note} times in a row with the same result, which you already have. ` +
    `Do something different. At ${sameResult.end} in a row this request ends.`,
  sameCommand: (times) =>
    `green-code: this exact command has now run ${times} times in a row. At ${sameCommand.end} in a row this request ends. ` +
    "If you are waiting for something, wait longer in one command. Otherwise do something different.",
  steps:
    `green-code: this request has used ${steps.note} of its ${steps.most} steps. Finish the most important part now. ` +
    `From step ${steps.most} no more commands run.`,
  noSteps:
    `green-code did not run this command: this request has used its ${steps.most} steps. ` +
    "Answer in text now: what is done, and what is left.",
}

// What a command gave when the engine reported no result for it: it failed.
const failed = Symbol("failed")

// The count of one request in one chat.
export function newTurn() {
  return { run: null, steps: new Set(), stepNote: false, stepLine: false, thoughts: new Map() }
}

// One more result in a row of the same command.
function settle(run, result) {
  run.open = null
  if (result === run.result) run.same++
  else {
    run.result = result
    run.same = 1
  }
}

// Before a command runs. { run: true }, or { refuse: text } when the model reads text in its
// place, or { end: name } when the request ends, with the name of its line. With { line: text }
// the run says that line once.
export function before(turn, { id, tool, args }) {
  if (turn.steps.size >= steps.most + steps.grace) return { end: "stepsOver" }
  if (turn.steps.size >= steps.most) {
    const first = !turn.stepLine
    turn.stepLine = true
    return first ? { refuse: notes.noSteps, line: lines.steps } : { refuse: notes.noSteps }
  }
  const key = `${tool}\n${JSON.stringify(args)}`
  if (turn.run?.key !== key) turn.run = { key, calls: 0, same: 0, result: undefined, open: null }
  const run = turn.run
  if (run.open !== null) settle(run, failed)
  run.calls++
  if (run.same >= sameResult.end - 1) return { end: "sameResult" }
  if (run.calls >= sameCommand.end) return { end: "sameCommand" }
  if (run.same >= sameResult.note) {
    // A command that is left out gave nothing new.
    run.same++
    return { refuse: notes.refused }
  }
  run.open = id
  return { run: true }
}

// After a command ran. The note to put under its result, or "".
export function after(turn, { id, output }) {
  const said = []
  const run = turn.run
  if (run && run.open === id) {
    settle(run, String(output))
    if (run.same === sameResult.note) said.push(notes.sameResult)
    else if (run.calls >= sameCommand.note) said.push(notes.sameCommand(run.calls))
  }
  if (turn.stepNote) {
    turn.stepNote = false
    said.push(notes.steps)
  }
  return said.join("\n\n")
}

// The model began an answer: one step. The engine tells it more than once.
export function step(turn, id) {
  if (turn.steps.has(id)) return
  turn.steps.add(id)
  if (turn.steps.size === steps.note) turn.stepNote = true
}

// Whether the last lines are one block, said limits.thinking.repeats times back to back.
function circles(all) {
  for (let size = 1; size <= thinking.block; size++) {
    const span = size * thinking.repeats
    if (all.length < span) break
    const from = all.length - span
    let length = 0
    for (let at = all.length - size; at < all.length; at++) length += all[at].length
    if (length < thinking.least) continue
    let same = true
    for (let at = from + size; at < all.length && same; at++) same = all[at] === all[at - size]
    if (same) return true
  }
  return false
}

// What is known of one part of the thinking: how much of its text came, the line that is not
// finished yet, and the last lines.
function thoughtOf(turn, id) {
  let part = turn.thoughts.get(id)
  if (!part) turn.thoughts.set(id, (part = { got: 0, rest: "", all: [] }))
  return part
}

// Whether this part is thinking. The model's answer comes in the same kind of pieces.
export function isThinking(turn, id) {
  return turn.thoughts.has(id)
}

// More text of one part of the thinking. True when it runs in a circle.
export function thinkingMore(turn, id, text) {
  const part = thoughtOf(turn, id)
  part.got += text.length
  const pieces = (part.rest + text).split("\n")
  part.rest = pieces.pop()
  const most = thinking.block * thinking.repeats
  for (const piece of pieces) {
    const line = piece.trim()
    if (!line) continue
    part.all.push(line)
    if (part.all.length > most) part.all.shift()
    if (circles(part.all)) return true
  }
  return false
}

// The whole text of one part so far, from an engine that also sends that: only what the
// pieces did not bring is counted.
export function thinkingIs(turn, id, text) {
  const { got } = thoughtOf(turn, id)
  return text.length > got ? thinkingMore(turn, id, text.slice(got)) : false
}
