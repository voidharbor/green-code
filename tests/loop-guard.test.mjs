import assert from "node:assert/strict"
import { test } from "node:test"
import * as guard from "../loop-guard.mjs"

const { limits } = guard

// One command of the model: asked for, and then run with this result. Without a result it
// failed, which the engine reports to no one.
function call(turn, n, command, result) {
  const id = `call_${n}`
  const verdict = guard.before(turn, { id, tool: "bash", args: { command } })
  const note = verdict.run && result !== undefined ? guard.after(turn, { id, output: result }) : ""
  return { ...verdict, note }
}

// The same command over and over. results(n) is what the n-th one prints.
function repeat(turn, times, results, command = "make test") {
  const all = []
  for (let n = 1; n <= times; n++) all.push(call(turn, n, command, results(n)))
  return all
}

test("the numbers are the ones that were agreed", () => {
  assert.deepEqual(limits, {
    sameResult: { note: 3, end: 10 },
    sameCommand: { note: 6, end: 20 },
    steps: { note: 120, most: 150, grace: 3 },
    thinking: { repeats: 8, block: 8, least: 20 },
  })
})

test("a command that gives the same result gets a note under the third result", () => {
  const all = repeat(guard.newTurn(), 3, () => "2 failed")
  assert.deepEqual(all.map((one) => one.run), [true, true, true])
  assert.deepEqual(all.map((one) => one.note !== ""), [false, false, true])
  assert.match(all[2].note, /third time in a row/)
  assert.match(all[2].note, /will not be run a fourth time/)
})

test("from the fourth time it is not run, and the tenth ends the request", () => {
  const all = repeat(guard.newTurn(), 10, () => "2 failed")
  for (const refused of all.slice(3, 9)) {
    assert.equal(refused.run, undefined)
    assert.match(refused.refuse, /did not run this command/)
    assert.match(refused.refuse, /At 10 in a row/)
  }
  assert.deepEqual(all[9], { end: "sameResult", note: "" })
})

test("another command in between starts the count again", () => {
  const turn = guard.newTurn()
  repeat(turn, 3, () => "2 failed")
  assert.equal(call(turn, 4, "git status", "clean").run, true)
  const again = repeat(turn, 3, () => "2 failed")
  assert.deepEqual(again.map((one) => one.run), [true, true, true])
  assert.equal(again[1].note, "")
  assert.notEqual(again[2].note, "")
})

test("the same words to another tool, or other words to the same tool, are another command", () => {
  const turn = guard.newTurn()
  for (let n = 1; n <= 12; n++) {
    const tool = n % 2 ? "read" : "grep"
    const id = `call_${n}`
    assert.deepEqual(guard.before(turn, { id, tool, args: { path: "a.txt" } }), { run: true })
    assert.equal(guard.after(turn, { id, output: "same" }), "")
  }
  for (let n = 13; n <= 24; n++) assert.equal(call(turn, n, `echo ${n}`, "same").note, "")
})

test("a command whose result changes every time is never refused, gets a note from the sixth, and the twentieth ends the request", () => {
  const all = repeat(guard.newTurn(), 20, (n) => `it is ${n} o'clock`)
  assert.deepEqual(all.slice(0, 19).map((one) => one.run), Array(19).fill(true))
  assert.deepEqual(all.slice(0, 5).map((one) => one.note), Array(5).fill(""))
  assert.match(all[5].note, /has now run 6 times in a row/)
  assert.match(all[5].note, /At 20 in a row/)
  assert.match(all[18].note, /has now run 19 times in a row/)
  assert.deepEqual(all[19], { end: "sameCommand", note: "" })
})

test("a result that changes once starts the count of same results again, not the count of the command", () => {
  const results = ["a", "a", "b", "b", "b", "b"]
  const all = repeat(guard.newTurn(), 6, (n) => results[n - 1])
  assert.deepEqual(all.map((one) => one.run), [true, true, true, true, true, undefined])
  assert.match(all[4].note, /third time in a row/)
  assert.match(all[5].refuse, /did not run this command/)
})

test("a command that fails the same way counts as the same result", () => {
  const all = repeat(guard.newTurn(), 5, () => undefined)
  assert.deepEqual(all.map((one) => one.run), [true, true, true, undefined, undefined])
  assert.match(all[3].refuse, /did not run this command/)
})

test("a result for a command the guard does not wait for changes nothing", () => {
  const turn = guard.newTurn()
  assert.equal(guard.after(turn, { id: "call_0", output: "x" }), "")
  call(turn, 1, "make test", "2 failed")
  assert.equal(guard.after(turn, { id: "call_1", output: "2 failed" }), "")
  assert.equal(guard.after(turn, { id: "call_9", output: "2 failed" }), "")
  assert.equal(call(turn, 2, "make test", "2 failed").note, "")
  assert.notEqual(call(turn, 3, "make test", "2 failed").note, "")
})

// The engine starts a new answer of the model for every step.
function steps(turn, from, to) {
  for (let n = from; n <= to; n++) guard.step(turn, `msg_${n}`)
}

test("step 120 puts one note under the next result", () => {
  const turn = guard.newTurn()
  steps(turn, 1, 119)
  assert.equal(call(turn, 1, "echo 1", "1").note, "")
  steps(turn, 120, 120)
  const told = call(turn, 2, "echo 2", "2")
  assert.match(told.note, /has used 120 of its 150 steps/)
  // The engine tells of the same answer again when it is finished: that is no new step.
  guard.step(turn, "msg_120")
  assert.equal(call(turn, 3, "echo 3", "3").note, "")
  steps(turn, 121, 149)
  assert.deepEqual(call(turn, 4, "echo 4", "4"), { run: true, note: "" })
})

test("from step 150 no command runs, and the line for the run is handed over once", () => {
  const turn = guard.newTurn()
  steps(turn, 1, 150)
  const first = call(turn, 1, "echo 1", "1")
  assert.equal(first.run, undefined)
  assert.match(first.refuse, /has used its 150 steps/)
  assert.equal(first.line, guard.lines.steps)
  steps(turn, 151, 152)
  const next = call(turn, 2, "echo 2", "2")
  assert.match(next.refuse, /has used its 150 steps/)
  assert.equal(next.line, undefined)
})

test("a model that still asks for commands three steps later is stopped", () => {
  const turn = guard.newTurn()
  steps(turn, 1, 152)
  assert.equal(call(turn, 1, "echo 1", "1").end, undefined)
  steps(turn, 153, 153)
  assert.deepEqual(call(turn, 2, "echo 2", "2"), { end: "stepsOver", note: "" })
})

test("the note of the steps and a note of a repeat both reach the model", () => {
  const turn = guard.newTurn()
  steps(turn, 1, 120)
  const all = repeat(turn, 3, () => "2 failed")
  assert.match(all[0].note, /has used 120 of its 150 steps/)
  assert.match(all[2].note, /third time in a row/)
  const both = guard.newTurn()
  repeat(both, 2, () => "2 failed")
  steps(both, 1, 120)
  const third = call(both, 3, "make test", "2 failed")
  assert.match(third.note, /third time in a row/)
  assert.match(third.note, /has used 120 of its 150 steps/)
})

const thought = "Or maybe the problem is the other way round."

test("thinking that says one line eight times in a row runs in a circle", () => {
  const turn = guard.newTurn()
  assert.equal(guard.thinkingMore(turn, "prt_1", "Let me look at the highlight code first.\n"), false)
  for (let n = 1; n <= 7; n++) assert.equal(guard.thinkingMore(turn, "prt_1", thought + "\n"), false, `after ${n}`)
  assert.equal(guard.thinkingMore(turn, "prt_1", thought + "\n"), true)
})

test("so does a block of lines, however the text arrives in pieces", () => {
  const block = "Maybe the index is off by one.\nNo, the index is right.\nThen the width must be wrong.\n"
  const turn = guard.newTurn()
  const text = "Start.\n" + block.repeat(8)
  let found = false
  for (let at = 0; at < text.length; at += 7) found = guard.thinkingMore(turn, "prt_1", text.slice(at, at + 7)) || found
  assert.equal(found, true)
  const seven = guard.newTurn()
  assert.equal(guard.thinkingMore(seven, "prt_1", "Start.\n" + block.repeat(7)), false)
})

test("empty lines and the spaces around a line do not hide a circle", () => {
  // Five thoughts with an empty line after each: a block of five, and of ten with the empty ones.
  const block = [1, 2, 3, 4, 5].map((n) => `Thought number ${n} of the circle.\n\n`).join("")
  assert.equal(guard.thinkingMore(guard.newTurn(), "prt_1", block.repeat(8)), true)
  assert.equal(guard.thinkingMore(guard.newTurn(), "prt_1", block.repeat(7)), false)
  // The same line, set in a little further each time.
  let moved = ""
  for (let n = 1; n <= 8; n++) moved += " ".repeat(n) + thought + "  \n"
  assert.equal(guard.thinkingMore(guard.newTurn(), "prt_1", moved), true)
})

test("honest thinking is left alone", () => {
  // A test written out in the head: one line many times, with other lines between and at most
  // four times in a row. The longest such run in the recorded jobs that passed.
  const wrong = 'self.assertEqual(self.login(password="wrong"), WRONG)\n'
  let draft = ""
  for (let n = 1; n <= 7; n++) draft += `def test_lock_${n}(self):\n` + wrong.repeat(4) + "self.assertEqual(self.login(), LOCKED)\n\n"
  assert.equal(guard.thinkingMore(guard.newTurn(), "prt_1", draft), false)
  // Short lines such as the end of a block are no thought.
  assert.equal(guard.thinkingMore(guard.newTurn(), "prt_1", "}\n".repeat(40) + "```\n".repeat(40)), false)
  // A line that is not finished yet is not counted.
  assert.equal(guard.thinkingMore(guard.newTurn(), "prt_1", (thought + "\n").repeat(7) + thought), false)
})

test("each part of the thinking is counted by itself", () => {
  const turn = guard.newTurn()
  assert.equal(guard.thinkingMore(turn, "prt_1", (thought + "\n").repeat(7)), false)
  assert.equal(guard.thinkingMore(turn, "prt_2", (thought + "\n").repeat(7)), false)
  assert.equal(guard.thinkingMore(turn, "prt_1", thought + "\n"), true)
})

test("the whole text so far counts only what the pieces did not bring", () => {
  const turn = guard.newTurn()
  const seven = (thought + "\n").repeat(7)
  assert.equal(guard.thinkingMore(turn, "prt_1", seven), false)
  assert.equal(guard.thinkingIs(turn, "prt_1", seven), false)
  assert.equal(guard.thinkingIs(turn, "prt_1", seven + thought + "\n"), true)
  // An engine that sends no pieces, only the text so far.
  const whole = guard.newTurn()
  assert.equal(guard.thinkingIs(whole, "prt_1", ""), false)
  assert.equal(guard.thinkingIs(whole, "prt_1", seven), false)
  assert.equal(guard.thinkingIs(whole, "prt_1", seven + thought + "\n"), true)
})

test("a part counts as thinking from the first word of it, even an empty one", () => {
  const turn = guard.newTurn()
  assert.equal(guard.isThinking(turn, "prt_1"), false)
  assert.equal(guard.thinkingIs(turn, "prt_1", ""), false)
  assert.equal(guard.isThinking(turn, "prt_1"), true)
  assert.equal(guard.isThinking(turn, "prt_2"), false)
  assert.equal(guard.thinkingMore(turn, "prt_2", "A thought.\n"), false)
  assert.equal(guard.isThinking(turn, "prt_2"), true)
})

test("the lines are these, word for word: programs read them", () => {
  assert.deepEqual(guard.lines, {
    sameResult: "green-code stopped the model: the same command gave the same result 10 times in a row. The work is not finished.",
    sameCommand: "green-code stopped the model: it ran the same command 20 times in a row. The work is not finished.",
    steps: "green-code stopped running commands: the model reached the limit of 150 steps for one request. Ask again for what is left.",
    stepsOver: "green-code stopped the model: it went on asking for commands after the limit of 150 steps. The work is not finished.",
    thinking: "green-code stopped the model: its thinking repeated the same lines 8 times in a row. The work is not finished.",
  })
})

test("every way to stop the model has its own line, with the numbers in it", () => {
  assert.deepEqual(Object.keys(guard.lines).sort(), ["sameCommand", "sameResult", "steps", "stepsOver", "thinking"])
  assert.equal(new Set(Object.values(guard.lines)).size, 5)
  for (const line of Object.values(guard.lines)) {
    assert.match(line, /^green-code stopped /)
    assert.doesNotMatch(line, /\n/)
  }
  assert.match(guard.lines.sameResult, /10 times in a row/)
  assert.match(guard.lines.sameCommand, /20 times in a row/)
  assert.match(guard.lines.steps, /150 steps/)
  assert.match(guard.lines.stepsOver, /150 steps/)
  assert.match(guard.lines.thinking, /8 times in a row/)
})
