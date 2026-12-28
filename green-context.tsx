/** @jsxImportSource @opentui/solid */
import type { TuiPluginApi, TuiPluginModule } from "@opencode-ai/plugin/tui"
import { saveError } from "./config-state.mjs"
import { contextChoices } from "./context-state.mjs"

function openContext(api: TuiPluginApi) {
  const choices = contextChoices(api.state)
  api.ui.dialog.replace(() => (
    <api.ui.DialogSelect
      title="Context"
      current={choices.current}
      options={choices.options}
      onSelect={({ value }) => {
        try {
          api.ui.toast({ variant: "info", message: choices.pick(value) })
        } catch {
          api.ui.toast({ variant: "error", message: saveError, duration: 12000 })
        }
        api.ui.dialog.clear()
      }}
    />
  ))
  api.ui.dialog.setSize("xlarge")
}

export default {
  id: "green-code-context",
  async tui(api) {
    api.keymap.registerLayer({
      commands: [{
        namespace: "palette",
        name: "green-code.context",
        title: "Context",
        desc: "How much the model can hold, and the project check",
        category: "green-code",
        slashName: "context",
        run: () => openContext(api),
      }],
    })
  },
} satisfies TuiPluginModule
