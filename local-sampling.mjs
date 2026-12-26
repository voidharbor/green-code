const localModels = new Set(["jarvis-ornith-ctx131072", "jarvis-q4-ctx131072-mtp"])

export default {
  id: "green-code-local-sampling",
  async server() {
    return {
      "chat.params": async ({ model }, params) => {
        if (model.providerID === "ollama" && localModels.has(model.id)) {
          // Ollama's compatible endpoint needs these model settings on each request.
          params.temperature = 0.7
          params.topP = 0.8
        }
      },
    }
  },
}
