/** @jsxImportSource @opentui/solid */
import type { TuiPluginApi, TuiPluginModule } from "@opencode-ai/plugin/tui"
import { useTerminalDimensions } from "@opentui/solid"
import { createMemo, For, Show } from "solid-js"
import { latestEdit, preview } from "./latest-edit.mjs"

function FollowEdit(props: { api: TuiPluginApi; sessionID: string }) {
  const theme = () => props.api.theme.current
  const edit = createMemo(() => latestEdit(props.api.state, props.sessionID))
  const body = createMemo(() => edit() && preview(edit()))
  const color = (line: string) => {
    if (!edit()?.patch && !edit()?.created) return theme().text
    if (line.startsWith("+")) return theme().diffAdded
    if (line.startsWith("-")) return theme().diffRemoved
    if (line.startsWith("@@")) return theme().textMuted
    return theme().text
  }

  return (
    <box flexShrink={0} flexDirection="column">
      <text fg={theme().primary}><b>Latest edit</b></text>
      <Show when={edit()} fallback={<text fg={theme().textMuted}>Waiting for the first edit.</text>}>
        {(change) => <>
          <text fg={theme().text} wrapMode="char"><b>{change().file}</b></text>
          <Show when={!change().patch && typeof change().content === "string" && !change().created}>
            <text fg={theme().textMuted}>Written contents</text>
          </Show>
          <Show when={body()?.lines.length} fallback={
            <text fg={theme().textMuted}>{change().content === "" ? "Empty file" : "No line diff recorded."}</text>
          }>
            <For each={body()?.lines}>{(line: string) => <text fg={color(line)} wrapMode="char">{line || " "}</text>}</For>
            <Show when={body()?.clipped}><text fg={theme().textMuted}>More lines in the diff viewer (/diff).</text></Show>
          </Show>
        </>}
      </Show>
    </box>
  )
}

function CompactEdit(props: { api: TuiPluginApi }) {
  const size = useTerminalDimensions()
  const theme = () => props.api.theme.current
  const edit = createMemo(() => {
    // OpenCode docks its sidebar only above 120 columns.
    if (size().width > 120 || size().height < 12) return
    const route = props.api.route.current
    const id = route.name === "session" && "params" in route && route.params?.sessionID
    if (typeof id === "string") return latestEdit(props.api.state, id)
  })
  const lines = createMemo(() => {
    const change = edit()
    if (!change) return []
    const rows = preview(change).lines
    const changes = change.patch || change.created ? rows.filter((line: string) => /^[+-]/.test(line)) : []
    return (changes.length ? changes : rows).slice(0, 2)
  })

  return (
    <Show when={edit()}>{(change) => (
      <box paddingX={2} backgroundColor={theme().backgroundPanel}>
        <text fg={theme().primary} wrapMode="none"><b>Latest edit</b>  {change().file}</text>
        <For each={lines()}>{(line: string) => <text fg={theme().text} wrapMode="none">{line || " "}</text>}</For>
      </box>
    )}</Show>
  )
}

export default {
  id: "green-code-follow-edits",
  async tui(api) {
    api.slots.register({
      order: -100,
      slots: {
        sidebar_content(_context, props) {
          return <FollowEdit api={api} sessionID={props.session_id} />
        },
        app_bottom() {
          return <CompactEdit api={api} />
        },
      },
    })
  },
} satisfies TuiPluginModule
