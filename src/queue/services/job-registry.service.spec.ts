import { Logger } from "@nestjs/common"
import { DiscoveryService } from "@nestjs/core"
import { Queue } from "bullmq"
import { JobProcessorMetadata } from "../decorators/queue.decorator"
import { JobProcessorInterface } from "../models/job-processor-interface"
import { DEFAULT_QUEUE } from "../queue.constants"
import { JobRegistryService } from "./job-registry.service"

describe("JobRegistryService", () => {
  const processor: JobProcessorInterface = { process: jest.fn() }

  const createRegistry = (
    metadataList: Array<string | JobProcessorMetadata>,
    queueNames: string[] = [DEFAULT_QUEUE],
    defaultQueueName?: string,
  ) => {
    const providers = metadataList.map((metadata) => ({
      instance: processor,
      metadata,
    }))

    const discoveryService = {
      getProviders: jest.fn().mockReturnValue(providers),
      getMetadataByDecorator: jest.fn(
        (_decorator: unknown, provider: { metadata: unknown }) =>
          provider.metadata,
      ),
    } as unknown as DiscoveryService

    const queues = new Map<string, Queue>(
      queueNames.map((name) => [name, {} as Queue]),
    )

    return new JobRegistryService(discoveryService, queues, defaultQueueName)
  }

  it("normalizes string metadata to the default queue", () => {
    const registry = createRegistry(["my-job"])

    expect(registry.getJob("my-job")).toEqual({
      name: "my-job",
      cron: undefined,
      queue: DEFAULT_QUEUE,
      instance: processor,
    })
  })

  it("resolves a job to its declared queue", () => {
    const registry = createRegistry(
      [{ name: "send_push", queue: "notifications" }],
      [DEFAULT_QUEUE, "notifications"],
    )

    expect(registry.resolveQueueName("send_push")).toBe("notifications")
  })

  it("resolves unregistered job names to the default queue", () => {
    const registry = createRegistry([])

    expect(registry.resolveQueueName("ad-hoc-job")).toBe(DEFAULT_QUEUE)
  })

  it("carries the cron expression", () => {
    const registry = createRegistry([{ name: "nightly", cron: "0 0 * * *" }])

    expect(registry.getJob("nightly")?.cron).toBe("0 0 * * *")
  })

  it("throws when the same job name is registered on two queues", () => {
    const registry = createRegistry(
      [
        { name: "refresh", queue: "sync" },
        { name: "refresh", queue: "notifications" },
      ],
      [DEFAULT_QUEUE, "sync", "notifications"],
    )

    expect(() => registry.getJobs()).toThrow(/refresh/)
  })

  it("keeps first-wins behavior for same-queue duplicates", () => {
    const warn = jest
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => undefined)
    const registry = createRegistry(["my-job", "my-job"])

    expect(registry.getJobs()).toHaveLength(1)
    // The same provider discovered twice is not a second processor.
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it("throws when a job references an unregistered queue", () => {
    const registry = createRegistry([{ name: "send_push", queue: "typo" }])

    expect(() => registry.getJobs()).toThrow(/send_push.*typo/)
  })

  it("uses the configured default queue for jobs that declare none", () => {
    const registry = createRegistry(["my-job"], ["main", "sync"], "main")

    expect(registry.getJob("my-job")?.queue).toBe("main")
    expect(registry.resolveQueueName("ad-hoc-job")).toBe("main")
  })

  describe("register", () => {
    const process = jest.fn()

    it("adds a job whose processor is a plain function", async () => {
      const registry = createRegistry([], [DEFAULT_QUEUE, "sync"])

      await registry.register({
        name: "refresh",
        queue: "sync",
        cron: "0 * * * *",
        data: { full: true },
        overlap: "allow",
        process,
      })

      expect(registry.getJob("refresh")).toEqual({
        name: "refresh",
        queue: "sync",
        cron: "0 * * * *",
        data: { full: true },
        overlap: "allow",
        instance: { process },
      })
      expect(registry.resolveQueueName("refresh")).toBe("sync")
    })

    it("lists runtime and decorated jobs together", async () => {
      const registry = createRegistry(["my-job"])

      await registry.register({ name: "refresh", process })

      expect(registry.getJobs().map((job) => job.name)).toEqual([
        "refresh",
        "my-job",
      ])
    })

    it("keeps the first registration of a name on the same queue", async () => {
      const registry = createRegistry([])
      const second = jest.fn()

      await registry.register({ name: "refresh", process })
      await registry.register({ name: "refresh", process: second })

      expect(registry.getJob("refresh")?.instance?.process).toBe(process)
    })

    it("keeps a job registered at runtime over a decorated processor of the same name, and says so", async () => {
      const warn = jest
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => undefined)
      const registry = createRegistry(["refresh"])
      const runtime = jest.fn()

      await registry.register({ name: "refresh", process: runtime })

      expect(registry.getJob("refresh")?.instance?.process).toBe(runtime)
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('"refresh" has more than one processor'),
      )
      warn.mockRestore()
    })

    it("throws when the name is already registered on another queue", async () => {
      const registry = createRegistry([], [DEFAULT_QUEUE, "sync"])
      await registry.register({ name: "refresh", queue: "sync", process })

      expect(() => registry.register({ name: "refresh", process })).toThrow(
        /refresh.*multiple queues/,
      )
    })

    it("throws when a decorated job uses the name on another queue", async () => {
      const registry = createRegistry(
        [{ name: "refresh", queue: "sync" }],
        [DEFAULT_QUEUE, "sync"],
      )
      await registry.register({ name: "refresh", process })

      expect(() => registry.getJobs()).toThrow(/refresh.*multiple queues/)
    })

    it("throws when the queue is not declared", () => {
      const registry = createRegistry([])

      expect(() =>
        registry.register({ name: "refresh", queue: "typo", process }),
      ).toThrow(/refresh.*typo/)
    })

    it("tells listeners about new jobs only, and waits for them", async () => {
      const registry = createRegistry([])
      const seen: string[] = []
      await registry.register({ name: "before", process })
      registry.onRegister(async (job) => {
        await Promise.resolve()
        seen.push(job.name)
      })

      await registry.register({ name: "after", process })
      await registry.register({ name: "after", process })

      expect(seen).toEqual(["after"])
    })
  })
})
