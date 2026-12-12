import { Logger } from "@nestjs/common"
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
import { JobRunnerService } from "../services/job-runner.service"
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
    const runner = new JobRunnerService(registry, options)
    const processor = new processorClass(registry, queue, runner, options)
    return { processor, processorClass, queue, otherQueue, registry }
  }

  const makeJob = (overrides: Partial<Job> = {}): Job =>
    ({ name: JOB_NAME, repeatJobKey: undefined, ...overrides }) as Job

  let errorSpy: jest.SpyInstance
  let warnSpy: jest.SpyInstance

  beforeEach(() => {
    errorSpy = jest
      .spyOn(Logger.prototype, "error")
      .mockImplementation(() => undefined)
    warnSpy = jest
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => undefined)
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

    it("passes on a concurrency of 0, which BullMQ refuses to start with", () => {
      const { processorClass } = createProcessor({
        queueName: DEFAULT_QUEUE,
        options: { concurrency: 0 },
      })

      expect(Reflect.getMetadata(WORKER_METADATA_KEY, processorClass)).toEqual({
        concurrency: 0,
      })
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
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('"my-job" failed'),
        expect.stringContaining(error.stack as string),
      )
    })

    it("logs the cause of a handler error", async () => {
      const error = new Error("handler blew up", {
        cause: new Error("connection reset"),
      })
      const { processor } = createProcessor({
        jobProcessor: { process: jest.fn().mockRejectedValue(error) },
      })

      await expect(processor.process(makeJob())).rejects.toBe(error)
      expect(errorSpy).toHaveBeenCalledWith(
        expect.any(String),
        expect.stringContaining("connection reset"),
      )
    })

    it("rethrows a DelayedError without logging it", async () => {
      const error = new DelayedError()
      const { processor } = createProcessor({
        jobProcessor: { process: jest.fn().mockRejectedValue(error) },
      })

      await expect(processor.process(makeJob())).rejects.toBe(error)
      expect(errorSpy).not.toHaveBeenCalled()
    })

    it("rethrows without logging when the module leaves failures to the processors", async () => {
      const error = new Error("handler blew up")
      const { processor } = createProcessor({
        jobProcessor: { process: jest.fn().mockRejectedValue(error) },
        options: { logJobFailures: false },
      })

      await expect(processor.process(makeJob())).rejects.toBe(error)
      expect(errorSpy).not.toHaveBeenCalled()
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

    it("drops the value the processor resolves, which BullMQ might not be able to store", async () => {
      const circular: Record<string, unknown> = {}
      circular.self = circular
      const { processor } = createProcessor({
        jobProcessor: { process: jest.fn().mockResolvedValue(circular) },
      })

      await expect(processor.process(makeJob())).resolves.toBeUndefined()
    })

    it("returns the value the processor resolves when the module is told to", async () => {
      const { processor } = createProcessor({
        jobProcessor: { process: jest.fn().mockResolvedValue({ sent: 3 }) },
        options: { returnValues: true },
      })

      await expect(processor.process(makeJob())).resolves.toEqual({ sent: 3 })
    })

    it("fails a job with an unknown name when the module is told to", async () => {
      const { processor } = createProcessor({
        options: { failUnknownJobs: true },
      })

      await expect(processor.process(makeJob())).rejects.toThrow(
        /No processor is registered for job "my-job" \(received on queue "default"\)/,
      )
    })

    it("runs a job registered at runtime", async () => {
      const process = jest.fn().mockResolvedValue(undefined)
      const { processor, registry } = createProcessor()
      await registry.register({ name: "runtime-job", process })
      const job = makeJob({ name: "runtime-job" })

      await processor.process(job, "lock-token")

      expect(process).toHaveBeenCalledWith(job, "lock-token")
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
    const scheduledOnItsQueue = {
      getJobSchedulers: jest
        .fn()
        .mockResolvedValue([{ key: JOB_NAME, name: JOB_NAME, pattern: CRON }]),
    }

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

    it("runs despite an active run when the job allows overlap", async () => {
      const jobProcessor: JobProcessorInterface = {
        process: jest.fn().mockResolvedValue(undefined),
      }
      const { processor, queue } = createProcessor({
        jobProcessor,
        metadata: { name: JOB_NAME, cron: CRON, overlap: "allow" },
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

      expect(jobProcessor.process).toHaveBeenCalledTimes(1)
      expect(queue.getActive).not.toHaveBeenCalled()
    })

    it("lets a run enqueued by hand overlap a cron run by default", async () => {
      const jobProcessor: JobProcessorInterface = {
        process: jest.fn().mockResolvedValue(undefined),
      }
      const { processor } = createProcessor({
        jobProcessor,
        metadata: { name: JOB_NAME, cron: CRON },
        queueOverrides: {
          getActive: jest.fn().mockResolvedValue([activeRun()]),
        },
      })

      await processor.process(makeJob({ id: "42" }))

      expect(jobProcessor.process).toHaveBeenCalledTimes(1)
    })

    it("skips a run enqueued by hand when the job skips all overlapping runs", async () => {
      const jobProcessor: JobProcessorInterface = {
        process: jest.fn().mockResolvedValue(undefined),
      }
      const { processor } = createProcessor({
        jobProcessor,
        metadata: { name: JOB_NAME, cron: CRON, overlap: "skip-all-runs" },
        otherQueueOverrides: {
          getActive: jest.fn().mockResolvedValue([activeRun()]),
        },
      })

      await processor.process(makeJob({ id: "42" }))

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
        otherQueueOverrides: scheduledOnItsQueue,
      })

      await processor.process(cronJob())

      expect(queue.removeJobScheduler).toHaveBeenCalledWith(JOB_NAME)
      expect(otherQueue.removeJobScheduler).not.toHaveBeenCalled()
      expect(jobProcessor.process).toHaveBeenCalledTimes(1)
    })

    it("keeps the scheduler left there while the job's own queue has none", async () => {
      const jobProcessor: JobProcessorInterface = {
        process: jest.fn().mockResolvedValue(undefined),
      }
      const { processor, queue } = createProcessor({
        jobProcessor,
        metadata: { name: JOB_NAME, cron: CRON, queue: "notifications" },
      })

      await processor.process(cronJob())

      expect(queue.removeJobScheduler).not.toHaveBeenCalled()
      expect(jobProcessor.process).toHaveBeenCalledTimes(1)
    })

    it("removes the scheduler left there by a job that is no longer a cron job", async () => {
      const jobProcessor: JobProcessorInterface = {
        process: jest.fn().mockResolvedValue(undefined),
      }
      const { processor, queue } = createProcessor({
        jobProcessor,
        metadata: { name: JOB_NAME, queue: "notifications" },
      })

      await processor.process(cronJob())

      expect(queue.removeJobScheduler).toHaveBeenCalledWith(JOB_NAME)
      expect(jobProcessor.process).toHaveBeenCalledTimes(1)
    })

    it("keeps the scheduler left there and still runs when its own queue cannot be read", async () => {
      const jobProcessor: JobProcessorInterface = {
        process: jest.fn().mockResolvedValue(undefined),
      }
      const { processor, queue } = createProcessor({
        jobProcessor,
        metadata: { name: JOB_NAME, cron: CRON, queue: "notifications" },
        otherQueueOverrides: {
          getJobSchedulers: jest
            .fn()
            .mockRejectedValue(new Error("redis is down")),
        },
      })

      await processor.process(cronJob())

      expect(queue.removeJobScheduler).not.toHaveBeenCalled()
      expect(jobProcessor.process).toHaveBeenCalledTimes(1)
    })

    it("runs when BullMQ lists a finished run as undefined among the active ones", async () => {
      const jobProcessor: JobProcessorInterface = {
        process: jest.fn().mockResolvedValue(undefined),
      }
      const { processor } = createProcessor({
        jobProcessor,
        metadata: { name: JOB_NAME, cron: CRON },
        queueOverrides: {
          getActive: jest.fn().mockResolvedValue([undefined, activeRun()]),
        },
      })

      await processor.process(cronJob())

      expect(jobProcessor.process).toHaveBeenCalledTimes(1)
    })

    it("still runs when the leftover scheduler cannot be removed", async () => {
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
        otherQueueOverrides: scheduledOnItsQueue,
      })

      await processor.process(cronJob())

      expect(jobProcessor.process).toHaveBeenCalledTimes(1)
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('leftover scheduler "my-job"'),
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

      await processor.onApplicationBootstrap()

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

      await processor.onApplicationBootstrap()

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

      await processor.onApplicationBootstrap()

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

    const movedJob = {
      name: JOB_NAME,
      cron: "*/5 * * * *",
      queue: "notifications",
    }
    const scheduledOnNotifications = {
      getJobSchedulers: jest
        .fn()
        .mockResolvedValue([
          { key: JOB_NAME, name: JOB_NAME, pattern: "*/5 * * * *" },
        ]),
    }

    it("removes a scheduler for a job that another process scheduled on its new queue", async () => {
      const { processor, queue } = createProcessor({
        jobProcessor,
        metadata: movedJob,
        queueOverrides: {
          getJobSchedulers: jest
            .fn()
            .mockResolvedValue([
              { key: "moved-key", name: JOB_NAME, pattern: "*/5 * * * *" },
            ]),
        },
        otherQueueOverrides: scheduledOnNotifications,
      })

      await processor.onApplicationBootstrap()

      expect(queue.removeJobScheduler).toHaveBeenCalledWith("moved-key")
      expect(queue.upsertJobScheduler).not.toHaveBeenCalled()
    })

    it("keeps a moved job's scheduler while its new queue has none", async () => {
      const { processor, queue } = createProcessor({
        jobProcessor,
        metadata: movedJob,
        queueOverrides: {
          getJobSchedulers: jest
            .fn()
            .mockResolvedValue([
              { key: JOB_NAME, name: JOB_NAME, pattern: "*/5 * * * *" },
            ]),
        },
      })

      await processor.onApplicationBootstrap()

      expect(queue.removeJobScheduler).not.toHaveBeenCalled()
    })

    it("keeps a moved job's scheduler when its new queue cannot be read", async () => {
      const { processor, queue } = createProcessor({
        jobProcessor,
        metadata: movedJob,
        queueOverrides: {
          getJobSchedulers: jest
            .fn()
            .mockResolvedValue([
              { key: JOB_NAME, name: JOB_NAME, pattern: "*/5 * * * *" },
            ]),
        },
        otherQueueOverrides: {
          getJobSchedulers: jest
            .fn()
            .mockRejectedValue(new Error("redis is down")),
        },
      })

      await processor.onApplicationBootstrap()

      expect(queue.removeJobScheduler).not.toHaveBeenCalled()
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('the scheduler of "my-job"'),
      )
    })

    it("removes a moved job's scheduler whose Redis hash is gone", async () => {
      const { processor, queue } = createProcessor({
        jobProcessor,
        metadata: movedJob,
        queueOverrides: {
          getJobSchedulers: jest
            .fn()
            .mockResolvedValue([{ key: JOB_NAME, name: undefined }]),
        },
        otherQueueOverrides: scheduledOnNotifications,
      })

      await processor.onApplicationBootstrap()

      expect(queue.removeJobScheduler).toHaveBeenCalledWith(JOB_NAME)
    })

    it("removes the scheduler of a job that moved and is no longer a cron job", async () => {
      const { processor, queue } = createProcessor({
        jobProcessor,
        metadata: { name: JOB_NAME, queue: "notifications" },
        queueOverrides: {
          getJobSchedulers: jest
            .fn()
            .mockResolvedValue([
              { key: JOB_NAME, name: JOB_NAME, pattern: "*/5 * * * *" },
            ]),
        },
      })

      await processor.onApplicationBootstrap()

      expect(queue.removeJobScheduler).toHaveBeenCalledWith(JOB_NAME)
    })

    describe("a job moved between two queues this process consumes", () => {
      const leftOnPreviousQueue = () =>
        jest
          .fn()
          .mockResolvedValue([
            { key: JOB_NAME, name: JOB_NAME, pattern: "*/5 * * * *" },
          ])

      const createBothProcessors = (
        upsertOnNewQueue: Queue["upsertJobScheduler"],
      ) => {
        const previousQueue = createQueue({
          getJobSchedulers: leftOnPreviousQueue(),
        })
        const newQueue = createQueue({ upsertJobScheduler: upsertOnNewQueue })
        const registry = createRegistry(
          jobProcessor,
          movedJob,
          new Map([
            [DEFAULT_QUEUE, previousQueue],
            ["notifications", newQueue],
          ]),
        )
        const runner = new JobRunnerService(registry)
        const processorOf = (name: string, queue: Queue) =>
          new (createQueueProcessor({ name }))(registry, queue, runner)

        return {
          previousQueue,
          previous: processorOf(DEFAULT_QUEUE, previousQueue),
          next: processorOf("notifications", newQueue),
        }
      }

      it("removes the previous scheduler only once the new one is written", async () => {
        let written = () => undefined as void
        const upsert = jest.fn(
          () => new Promise<void>((resolve) => (written = resolve)),
        ) as unknown as Queue["upsertJobScheduler"]
        const { previous, next, previousQueue } = createBothProcessors(upsert)

        const started = Promise.all([
          previous.onApplicationBootstrap(),
          next.onApplicationBootstrap(),
        ])
        await new Promise(setImmediate)
        expect(upsert).toHaveBeenCalledTimes(1)
        expect(previousQueue.removeJobScheduler).not.toHaveBeenCalled()

        written()
        await started

        expect(previousQueue.removeJobScheduler).toHaveBeenCalledWith(JOB_NAME)
      })

      it("keeps the previous scheduler when the new one cannot be written", async () => {
        const upsert = jest.fn().mockRejectedValue(new Error("redis is down"))
        const { previous, next, previousQueue } = createBothProcessors(upsert)

        const [previousStart, nextStart] = await Promise.allSettled([
          previous.onApplicationBootstrap(),
          next.onApplicationBootstrap(),
        ])

        expect(previousStart.status).toBe("fulfilled")
        expect(nextStart.status).toBe("rejected")
        expect(previousQueue.removeJobScheduler).not.toHaveBeenCalled()
      })

      it.each([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])(
        "removes the previous scheduler once when the new one is written %i microtasks into start-up",
        async (microtasks) => {
          const upsert = jest.fn(async () => {
            for (let elapsed = 0; elapsed < microtasks; elapsed++) {
              await Promise.resolve()
            }
          }) as unknown as Queue["upsertJobScheduler"]
          const { previous, next, previousQueue } = createBothProcessors(upsert)

          await Promise.all([
            previous.onApplicationBootstrap(),
            next.onApplicationBootstrap(),
          ])

          expect(previousQueue.removeJobScheduler).toHaveBeenCalledTimes(1)
          expect(previousQueue.removeJobScheduler).toHaveBeenCalledWith(
            JOB_NAME,
          )
        },
      )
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

      await processor.onApplicationBootstrap()

      expect(queue.removeJobScheduler).not.toHaveBeenCalled()
    })

    it("ignores undefined scheduler entries left behind by evicted Redis hashes", async () => {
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

      await processor.onApplicationBootstrap()

      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("1 BullMQ scheduler(s) with missing metadata"),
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
    })

    it("warns about a stale scheduler it could not remove, and still schedules", async () => {
      const { processor, queue } = createProcessor({
        jobProcessor,
        metadata: { name: JOB_NAME, cron: "*/5 * * * *" },
        queueOverrides: {
          getJobSchedulers: jest
            .fn()
            .mockResolvedValue([
              { key: "stale-key", name: JOB_NAME, pattern: "0 0 * * *" },
            ]),
          removeJobScheduler: jest
            .fn()
            .mockRejectedValue(new Error("redis is down")),
        },
      })

      await processor.onApplicationBootstrap()

      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('stale scheduler "stale-key"'),
      )
      expect(queue.upsertJobScheduler).toHaveBeenCalledTimes(1)
    })

    it("gives scheduled runs the payload the job declares", async () => {
      const { processor, queue } = createProcessor({
        jobProcessor,
        metadata: {
          name: JOB_NAME,
          cron: "*/5 * * * *",
          data: { source: "schedule" },
        },
      })

      await processor.onApplicationBootstrap()

      expect(queue.upsertJobScheduler).toHaveBeenCalledWith(
        JOB_NAME,
        { pattern: "*/5 * * * *" },
        expect.objectContaining({ data: { source: "schedule" } }),
      )
    })

    it("keeps the retention the queue declares for its jobs", async () => {
      const { processor, queue } = createProcessor({
        jobProcessor,
        metadata: { name: JOB_NAME, cron: "*/5 * * * *" },
        queueOverrides: {
          defaultJobOptions: { removeOnComplete: { age: 3600 }, attempts: 3 },
        } as Partial<Queue>,
      })

      await processor.onApplicationBootstrap()

      expect(queue.upsertJobScheduler).toHaveBeenCalledWith(
        JOB_NAME,
        { pattern: "*/5 * * * *" },
        {
          name: JOB_NAME,
          opts: {
            removeOnComplete: { age: 3600 },
            removeOnFail: { age: 7 * 24 * 3600, count: 1000 },
          },
        },
      )
    })

    it("does not touch schedulers before the application has started", () => {
      const { queue } = createProcessor({
        jobProcessor,
        metadata: { name: JOB_NAME, cron: "*/5 * * * *" },
      })

      expect(queue.getJobSchedulers).not.toHaveBeenCalled()
      expect(queue.upsertJobScheduler).not.toHaveBeenCalled()
    })

    describe("a job registered at runtime", () => {
      const lateJob = {
        name: "late-job",
        cron: "0 3 * * *",
        process: jest.fn(),
      }

      it("is scheduled at startup when registered before it", async () => {
        const { processor, queue, registry } = createProcessor()
        await registry.register(lateJob)

        await processor.onApplicationBootstrap()

        expect(queue.upsertJobScheduler).toHaveBeenCalledWith(
          "late-job",
          { pattern: "0 3 * * *" },
          expect.objectContaining({ name: "late-job" }),
        )
      })

      it("is scheduled on its own when registered after startup", async () => {
        const { processor, queue, registry } = createProcessor({
          jobProcessor,
          metadata: { name: JOB_NAME, cron: "*/5 * * * *" },
          queueOverrides: {
            getJobSchedulers: jest.fn().mockResolvedValue([
              { key: JOB_NAME, name: JOB_NAME, pattern: "*/5 * * * *" },
              { key: "late-job", name: "late-job", pattern: "0 0 * * *" },
            ]),
          },
        })
        await processor.onApplicationBootstrap()
        jest.mocked(queue.upsertJobScheduler).mockClear()

        await registry.register(lateJob)

        expect(queue.removeJobScheduler).toHaveBeenCalledTimes(1)
        expect(queue.removeJobScheduler).toHaveBeenCalledWith("late-job")
        expect(queue.upsertJobScheduler).toHaveBeenCalledTimes(1)
        expect(queue.upsertJobScheduler).toHaveBeenCalledWith(
          "late-job",
          { pattern: "0 3 * * *" },
          expect.objectContaining({ name: "late-job" }),
        )
      })

      it("loses the scheduler it left on another queue when registered after startup", async () => {
        const { processor, queue, registry } = createProcessor({
          queueOverrides: {
            getJobSchedulers: jest
              .fn()
              .mockResolvedValue([
                { key: "late-job", name: "late-job", pattern: "0 3 * * *" },
              ]),
          },
          otherQueueOverrides: {
            getJobSchedulers: jest
              .fn()
              .mockResolvedValue([
                { key: "late-job", name: "late-job", pattern: "0 3 * * *" },
              ]),
          },
        })
        await processor.onApplicationBootstrap()

        await registry.register({ ...lateJob, queue: "notifications" })

        expect(queue.removeJobScheduler).toHaveBeenCalledWith("late-job")
        expect(queue.upsertJobScheduler).not.toHaveBeenCalled()
      })
    })
  })
})
