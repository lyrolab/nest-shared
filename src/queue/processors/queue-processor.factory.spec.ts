import { DiscoveryService } from "@nestjs/core"
import { DelayedError, Job, Queue, Telemetry } from "bullmq"
import { JobProcessorMetadata } from "../decorators/queue.decorator"
import { QueueModuleOptions } from "../interfaces/queue-options.interface"
import { JobProcessorInterface } from "../models/job-processor-interface"
import {
  DEFAULT_QUEUE,
  PROCESSOR_METADATA_KEY,
  WORKER_METADATA_KEY,
} from "../queue.constants"
import { JobRegistryService } from "../services/job-registry.service"
import { createQueueProcessor } from "./queue-processor.factory"

describe("createQueueProcessor", () => {
  const JOB_NAME = "my-job"

  const createRegistry = (
    jobProcessor: JobProcessorInterface | null,
    metadata: string | JobProcessorMetadata,
    queues: Map<string, Queue>,
  ) => {
    const provider = { instance: jobProcessor }

    const discoveryService = {
      getProviders: jest.fn().mockReturnValue(jobProcessor ? [provider] : []),
      getMetadataByDecorator: jest.fn().mockReturnValue(metadata),
    } as unknown as DiscoveryService

    return new JobRegistryService(discoveryService, queues)
  }

  const createQueue = (overrides: Partial<Queue> = {}) =>
    ({
      getActive: jest.fn().mockResolvedValue([]),
      getJobSchedulers: jest.fn().mockResolvedValue([]),
      removeJobScheduler: jest.fn().mockResolvedValue(undefined),
      upsertJobScheduler: jest.fn().mockResolvedValue(undefined),
      ...overrides,
    }) as unknown as Queue

  const createProcessor = ({
    jobProcessor = null,
    metadata = JOB_NAME,
    queueName = DEFAULT_QUEUE,
    concurrency,
    queueOverrides = {},
    otherQueueOverrides = {},
    options,
  }: {
    jobProcessor?: JobProcessorInterface | null
    metadata?: string | JobProcessorMetadata
    queueName?: string
    concurrency?: number
    queueOverrides?: Partial<Queue>
    otherQueueOverrides?: Partial<Queue>
    options?: QueueModuleOptions
  } = {}) => {
    const processorClass = createQueueProcessor({
      name: queueName,
      concurrency,
    })
    const queue = createQueue(queueOverrides)
    const otherQueue = createQueue(otherQueueOverrides)
    const otherQueueName =
      queueName === DEFAULT_QUEUE ? "notifications" : DEFAULT_QUEUE
    const registry = createRegistry(
      jobProcessor,
      metadata,
      new Map([
        [queueName, queue],
        [otherQueueName, otherQueue],
      ]),
    )
    const processor = new processorClass(registry, queue, options)
    return { processor, processorClass, queue, otherQueue }
  }

  const makeJob = (overrides: Partial<Job> = {}): Job =>
    ({ name: JOB_NAME, repeatJobKey: undefined, ...overrides }) as Job

  beforeEach(() => {
    jest.spyOn(console, "error").mockImplementation(() => undefined)
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  describe("class generation", () => {
    it("binds the generated class to its queue", () => {
      const processorClass = createQueueProcessor({ name: "notifications" })

      expect(
        Reflect.getMetadata(PROCESSOR_METADATA_KEY, processorClass),
      ).toEqual({ name: "notifications" })
      expect(processorClass.name).toBe("QueueProcessor_notifications")
    })

    it("generates distinct classes per queue", () => {
      const first = createQueueProcessor({ name: "sync" })
      const second = createQueueProcessor({ name: "notifications" })

      expect(first).not.toBe(second)
      expect(Reflect.getMetadata(PROCESSOR_METADATA_KEY, second)).toEqual({
        name: "notifications",
      })
    })
  })

  describe("worker metadata", () => {
    it("combines the definition's concurrency with the telemetry option", () => {
      const telemetry = { tracer: {} } as unknown as Telemetry
      const { processorClass } = createProcessor({
        queueName: "notifications",
        concurrency: 7,
        options: { telemetry },
      })

      expect(Reflect.getMetadata(WORKER_METADATA_KEY, processorClass)).toEqual({
        concurrency: 7,
        telemetry,
      })
    })

    it("falls back to the module-level concurrency for the default queue", () => {
      const { processorClass } = createProcessor({
        queueName: DEFAULT_QUEUE,
        options: { concurrency: 5 },
      })

      expect(Reflect.getMetadata(WORKER_METADATA_KEY, processorClass)).toEqual({
        concurrency: 5,
      })
    })

    it("does not apply the module-level concurrency to named queues", () => {
      const { processorClass } = createProcessor({
        queueName: "notifications",
        options: { concurrency: 5 },
      })

      expect(
        Reflect.getMetadata(WORKER_METADATA_KEY, processorClass),
      ).toBeUndefined()
    })

    it("sets no worker metadata without concurrency or telemetry", () => {
      const { processorClass } = createProcessor({
        queueName: "notifications",
      })

      expect(
        Reflect.getMetadata(WORKER_METADATA_KEY, processorClass),
      ).toBeUndefined()
    })
  })

  describe("process", () => {
    it("rethrows handler errors so BullMQ can mark the job failed and retry", async () => {
      const error = new Error("handler blew up")
      const { processor } = createProcessor({
        jobProcessor: { process: jest.fn().mockRejectedValue(error) },
      })

      await expect(processor.process(makeJob())).rejects.toBe(error)
      expect(console.error).toHaveBeenCalledWith(error)
    })

    it("rethrows a DelayedError without logging it", async () => {
      const error = new DelayedError()
      const { processor } = createProcessor({
        jobProcessor: { process: jest.fn().mockRejectedValue(error) },
      })

      await expect(processor.process(makeJob())).rejects.toBe(error)
      expect(console.error).not.toHaveBeenCalled()
    })

    it("forwards the job lock token to the handler", async () => {
      const jobProcessor: JobProcessorInterface = {
        process: jest.fn().mockResolvedValue(undefined),
      }
      const { processor } = createProcessor({ jobProcessor })
      const job = makeJob()

      await processor.process(job, "lock-token")

      expect(jobProcessor.process).toHaveBeenCalledWith(job, "lock-token")
    })

    it("resolves without throwing when the handler succeeds", async () => {
      const jobProcessor: JobProcessorInterface = {
        process: jest.fn().mockResolvedValue(undefined),
      }
      const { processor } = createProcessor({ jobProcessor })

      await expect(processor.process(makeJob())).resolves.toBeUndefined()
      expect(jobProcessor.process).toHaveBeenCalledTimes(1)
    })

    it("does nothing when no processor is registered for the job", async () => {
      const { processor } = createProcessor()

      await expect(processor.process(makeJob())).resolves.toBeUndefined()
    })

    it("processes a job that arrives on a queue other than its registered one", async () => {
      const jobProcessor: JobProcessorInterface = {
        process: jest.fn().mockResolvedValue(undefined),
      }
      const { processor, queue } = createProcessor({
        jobProcessor,
        metadata: { name: JOB_NAME, queue: "notifications" },
      })
      const job = makeJob()

      await processor.process(job, "lock-token")

      expect(jobProcessor.process).toHaveBeenCalledWith(job, "lock-token")
      expect(queue.removeJobScheduler).not.toHaveBeenCalled()
    })

    it("processes jobs registered on its own named queue", async () => {
      const jobProcessor: JobProcessorInterface = {
        process: jest.fn().mockResolvedValue(undefined),
      }
      const { processor } = createProcessor({
        jobProcessor,
        queueName: "notifications",
        metadata: { name: JOB_NAME, queue: "notifications" },
      })

      await processor.process(makeJob())

      expect(jobProcessor.process).toHaveBeenCalledTimes(1)
    })
  })

  describe("cron runs", () => {
    const CRON = "*/5 * * * *"
    const cronJob = (overrides: Partial<Job> = {}) =>
      makeJob({
        id: "repeat:my-job:1000",
        repeatJobKey: JOB_NAME,
        ...overrides,
      })
    const activeRun = (overrides: Partial<Job> = {}) =>
      ({ id: "repeat:my-job:1000", name: JOB_NAME, ...overrides }) as Job

    it("runs when it is the only active run of its job", async () => {
      const jobProcessor: JobProcessorInterface = {
        process: jest.fn().mockResolvedValue(undefined),
      }
      const { processor } = createProcessor({
        jobProcessor,
        metadata: { name: JOB_NAME, cron: CRON },
        queueOverrides: {
          getActive: jest
            .fn()
            .mockResolvedValue([activeRun(), activeRun({ name: "other-job" })]),
        },
      })

      await processor.process(cronJob())

      expect(jobProcessor.process).toHaveBeenCalledTimes(1)
    })

    it("is skipped while another run of the job is active on its queue", async () => {
      const jobProcessor: JobProcessorInterface = {
        process: jest.fn().mockResolvedValue(undefined),
      }
      const { processor } = createProcessor({
        jobProcessor,
        metadata: { name: JOB_NAME, cron: CRON },
        queueOverrides: {
          getActive: jest
            .fn()
            .mockResolvedValue([
              activeRun(),
              activeRun({ id: "repeat:my-job:700" }),
            ]),
        },
      })

      await processor.process(cronJob())

      expect(jobProcessor.process).not.toHaveBeenCalled()
    })

    it("is skipped while a run with the same id is active on another queue", async () => {
      const jobProcessor: JobProcessorInterface = {
        process: jest.fn().mockResolvedValue(undefined),
      }
      const { processor } = createProcessor({
        jobProcessor,
        metadata: { name: JOB_NAME, cron: CRON },
        queueOverrides: {
          getActive: jest.fn().mockResolvedValue([activeRun()]),
        },
        otherQueueOverrides: {
          getActive: jest.fn().mockResolvedValue([activeRun()]),
        },
      })

      await processor.process(cronJob())

      expect(jobProcessor.process).not.toHaveBeenCalled()
    })

    it("runs on the queue it arrives on and removes the scheduler left there", async () => {
      const jobProcessor: JobProcessorInterface = {
        process: jest.fn().mockResolvedValue(undefined),
      }
      const { processor, queue, otherQueue } = createProcessor({
        jobProcessor,
        metadata: { name: JOB_NAME, cron: CRON, queue: "notifications" },
        queueOverrides: {
          getActive: jest.fn().mockResolvedValue([activeRun()]),
        },
      })

      await processor.process(cronJob())

      expect(queue.removeJobScheduler).toHaveBeenCalledWith(JOB_NAME)
      expect(otherQueue.removeJobScheduler).not.toHaveBeenCalled()
      expect(jobProcessor.process).toHaveBeenCalledTimes(1)
    })

    it("still runs when the leftover scheduler cannot be removed", async () => {
      const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {})
      const jobProcessor: JobProcessorInterface = {
        process: jest.fn().mockResolvedValue(undefined),
      }
      const { processor } = createProcessor({
        jobProcessor,
        metadata: { name: JOB_NAME, cron: CRON, queue: "notifications" },
        queueOverrides: {
          removeJobScheduler: jest
            .fn()
            .mockRejectedValue(new Error("redis is down")),
        },
      })

      await processor.process(cronJob())

      expect(jobProcessor.process).toHaveBeenCalledTimes(1)
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('leftover scheduler "my-job"'),
        expect.any(Error),
      )
    })

    it("keeps the scheduler of a cron run on its registered queue", async () => {
      const jobProcessor: JobProcessorInterface = {
        process: jest.fn().mockResolvedValue(undefined),
      }
      const { processor, queue } = createProcessor({
        jobProcessor,
        metadata: { name: JOB_NAME, cron: CRON },
      })

      await processor.process(cronJob())

      expect(queue.removeJobScheduler).not.toHaveBeenCalled()
      expect(jobProcessor.process).toHaveBeenCalledTimes(1)
    })
  })

  describe("cron scheduling", () => {
    const jobProcessor: JobProcessorInterface = { process: jest.fn() }

    it("upserts a scheduler for its own cron jobs", async () => {
      const { processor, queue } = createProcessor({
        jobProcessor,
        metadata: { name: JOB_NAME, cron: "*/5 * * * *" },
      })

      await processor.onModuleInit()

      expect(queue.upsertJobScheduler).toHaveBeenCalledWith(
        JOB_NAME,
        { pattern: "*/5 * * * *" },
        {
          name: JOB_NAME,
          opts: {
            removeOnComplete: { count: 100 },
            removeOnFail: { age: 7 * 24 * 3600, count: 1000 },
          },
        },
      )
    })

    it("does not schedule cron jobs registered on another queue", async () => {
      const { processor, queue } = createProcessor({
        jobProcessor,
        metadata: {
          name: JOB_NAME,
          cron: "*/5 * * * *",
          queue: "notifications",
        },
      })

      await processor.onModuleInit()

      expect(queue.upsertJobScheduler).not.toHaveBeenCalled()
    })

    it("removes a scheduler whose cron pattern changed before upserting", async () => {
      const { processor, queue } = createProcessor({
        jobProcessor,
        metadata: { name: JOB_NAME, cron: "*/5 * * * *" },
        queueOverrides: {
          getJobSchedulers: jest
            .fn()
            .mockResolvedValue([
              { key: "stale-key", name: JOB_NAME, pattern: "0 0 * * *" },
            ]),
        },
      })

      await processor.onModuleInit()

      expect(queue.removeJobScheduler).toHaveBeenCalledWith("stale-key")
      expect(queue.upsertJobScheduler).toHaveBeenCalledWith(
        JOB_NAME,
        { pattern: "*/5 * * * *" },
        {
          name: JOB_NAME,
          opts: {
            removeOnComplete: { count: 100 },
            removeOnFail: { age: 7 * 24 * 3600, count: 1000 },
          },
        },
      )
    })

    it("removes a scheduler for a job that moved to another queue", async () => {
      const { processor, queue } = createProcessor({
        jobProcessor,
        metadata: {
          name: JOB_NAME,
          cron: "*/5 * * * *",
          queue: "notifications",
        },
        queueOverrides: {
          getJobSchedulers: jest
            .fn()
            .mockResolvedValue([
              { key: "moved-key", name: JOB_NAME, pattern: "*/5 * * * *" },
            ]),
        },
      })

      await processor.onModuleInit()

      expect(queue.removeJobScheduler).toHaveBeenCalledWith("moved-key")
      expect(queue.upsertJobScheduler).not.toHaveBeenCalled()
    })

    it("leaves schedulers unknown to the module untouched", async () => {
      const { processor, queue } = createProcessor({
        queueOverrides: {
          getJobSchedulers: jest
            .fn()
            .mockResolvedValue([
              { key: "foreign-key", name: "foreign-job", pattern: "0 0 * * *" },
            ]),
        },
      })

      await processor.onModuleInit()

      expect(queue.removeJobScheduler).not.toHaveBeenCalled()
    })

    it("ignores undefined scheduler entries left behind by evicted Redis hashes", async () => {
      const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {})
      try {
        const { processor, queue } = createProcessor({
          jobProcessor,
          metadata: { name: JOB_NAME, cron: "*/5 * * * *" },
          queueOverrides: {
            getJobSchedulers: jest
              .fn()
              .mockResolvedValue([
                undefined,
                { key: "stale-key", name: JOB_NAME, pattern: "0 0 * * *" },
              ]),
          },
        })

        await processor.onModuleInit()

        expect(warnSpy).toHaveBeenCalledWith(
          expect.stringContaining(
            "1 BullMQ scheduler(s) with missing metadata",
          ),
        )
        expect(queue.removeJobScheduler).toHaveBeenCalledWith("stale-key")
        expect(queue.upsertJobScheduler).toHaveBeenCalledWith(
          JOB_NAME,
          { pattern: "*/5 * * * *" },
          {
            name: JOB_NAME,
            opts: {
              removeOnComplete: { count: 100 },
              removeOnFail: { age: 7 * 24 * 3600, count: 1000 },
            },
          },
        )
      } finally {
        warnSpy.mockRestore()
      }
    })
  })
})
