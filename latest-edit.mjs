import path from "node:path"

function completedEdit(part) {
  if (part.type !== "tool" || part.state.status !== "completed") return
  const { input = {}, metadata = {}, time } = part.state
  if (part.tool === "apply_patch") {
    const last = Array.isArray(metadata.files) ? metadata.files.at(-1) : undefined
    if (!last) return
    return { file: last.movePath || last.filePath, patch: last.patch, time: time.end }
  }
  if (part.tool !== "edit" && part.tool !== "write") return
  return {
    file: metadata.filepath || input.filePath,
    patch: metadata.diff || metadata.filediff?.patch,
    content: part.tool === "write" ? input.content : undefined,
    created: metadata.exists === false,
    time: time.end,
  }
}

export function latestEdit(state, sessionID) {
  const messages = state.session.messages(sessionID)
  const session = state.session.get(sessionID)
  const directory = session?.directory || state.path.directory
  const root = state.path.worktree === "/" ? directory : state.path.worktree
  const revert = session?.revert

  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    if (message.role !== "assistant") continue
    if (revert && message.id > revert.messageID) continue
    if (message.id === revert?.messageID && !revert.partID) continue

    let edit
    let snapshotFile
    for (const part of state.part(message.id)) {
      if (revert?.messageID === message.id && part.id >= revert.partID) break
      if (part.type === "patch" && part.files.length) snapshotFile = part.files.at(-1)
      const change = completedEdit(part)
      if (typeof change?.file === "string" && (!edit || change.time >= edit.time)) edit = change
    }

    const file = edit?.file || snapshotFile
    if (!file) continue
    const relative = path.relative(root, path.resolve(directory, file))
    if (edit?.patch) return { file: relative, patch: edit.patch }

    // OpenCode records whole-file writes and shell changes in the turn's snapshot.
    const parent = messages.find((entry) => entry.id === message.parentID)
    const patch = parent?.summary?.diffs?.find((diff) => diff.file === relative)?.patch
    return { file: relative, patch, content: edit?.content, created: edit?.created }
  }
}

const lineLimit = 48

export function preview(edit) {
  let text = edit.patch || edit.content
  if (typeof text !== "string" || text.length === 0) return { lines: [], clipped: false }
  if (edit.patch) {
    const hunkStart = text.search(/^@@ /m)
    if (hunkStart >= 0) text = text.slice(hunkStart)
  }
  // Drop only the final newline, so a blank line inside a long diff still counts.
  const rows = text.replace(/\n$/, "").split("\n", lineLimit + 1)
  return {
    lines: rows.slice(0, lineLimit).map((row) => {
      const value = row.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "").replaceAll("\t", "  ")
      const line = value.length > 240 ? value.slice(0, 239) + "…" : value
      return edit.created && !edit.patch ? "+" + line : line
    }),
    clipped: rows.length > lineLimit,
  }
}
