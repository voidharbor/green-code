// /chrome turns the browser tools on and off. They are off at the start because their
// descriptions take about 5,000 tokens of the model's context while they are on.
const server = "chrome"

async function connected(api) {
  const result = await api.client.mcp.status()
  const entry = result.data?.[server]
  return { known: Boolean(entry), on: entry?.status === "connected", error: entry?.error }
}

async function toggle(api) {
  const before = await connected(api)
  if (!before.known) {
    api.ui.toast({ variant: "error", message: "The browser tools are not set up in this green-code." })
    return
  }
  if (before.on) {
    await api.client.mcp.disconnect({ name: server })
    api.ui.toast({ variant: "info", message: "Browser tools are off." })
    return
  }
  api.ui.toast({ variant: "info", message: "Starting the browser tools. The first time can take a minute." })
  await api.client.mcp.connect({ name: server })
  const after = await connected(api)
  if (after.on) {
    api.ui.toast({
      variant: "success",
      message: "Browser tools are on. Ask for a page, for example: open example.com and read it to me.",
      duration: 8000,
    })
    return
  }
  api.ui.toast({
    variant: "error",
    message: `The browser tools did not start${after.error ? ` (${after.error})` : ""}. They need Node.js and Chrome, see the README.`,
    duration: 12000,
  })
}

export default {
  id: "green-code-chrome",
  async tui(api) {
    api.command?.register(() => [
      {
        title: "Browser tools on or off",
        value: "green-code.chrome",
        description: "Let the model open and read web pages in its own Chrome",
        category: "green-code",
        slash: { name: "chrome" },
        onSelect: () =>
          toggle(api).catch((problem) =>
            api.ui.toast({ variant: "error", message: `The browser tools could not be switched: ${problem}` }),
          ),
      },
    ])
  },
}
