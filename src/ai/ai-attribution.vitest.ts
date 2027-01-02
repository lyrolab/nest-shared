import { embed, generateText, registerTelemetry } from "ai"
import { MockEmbeddingModelV4, MockLanguageModelV4 } from "ai/test"
import { expect, it, vi } from "vitest"
import { aiAttribution } from "./ai-attribution"

const attribution = aiAttribution({
  functionId: "note.summarize",
  actor: "user:42",
})

const reported = {
  functionId: "note.summarize",
  runtimeContext: { actor: "user:42" },
}

it("reaches the telemetry of AI SDK calls and stays out of the model call", async () => {
  const onEnd = vi.fn()
  registerTelemetry({ onEnd })
  const model = new MockLanguageModelV4({
    doGenerate: {
      content: [{ type: "text", text: "short" }],
      finishReason: { unified: "stop", raw: "stop" },
      usage: {
        inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 1, text: 1, reasoning: 0 },
      },
      warnings: [],
    },
  })
  const embeddingModel = new MockEmbeddingModelV4({
    doEmbed: { embeddings: [[1]], warnings: [] },
  })

  await generateText({ model, prompt: "long", ...attribution })
  await embed({ model: embeddingModel, value: "long", ...attribution })

  expect(onEnd).toHaveBeenCalledTimes(2)
  expect(onEnd).toHaveBeenNthCalledWith(1, expect.objectContaining(reported))
  expect(onEnd).toHaveBeenNthCalledWith(2, expect.objectContaining(reported))
  expect(JSON.stringify(model.doGenerateCalls)).not.toContain("user:42")
})
