export default {
  id: "green-code-local-sampling",
  async server() {
    return {
      "chat.params": async ({ model }, params) => {
        if (model.providerID === "ollama") {
          // Ollama's compatible endpoint needs these model settings on each request.
          params.temperature = 0.7
          params.topP = 0.8
        }
      },
    }
  },
}
