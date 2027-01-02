import { BullModule, getQueueToken } from "@nestjs/bullmq"
import { Test } from "@nestjs/testing"
import { Queue, Telemetry } from "bullmq"
import { agent as request } from "supertest"
import { App } from "supertest/types"
import { BaseQueueProcessor } from "./processors/base-queue.processor"
import { DEFAULT_QUEUE, WORKER_METADATA_KEY } from "./queue.constants"
import { JobRunnerService } from "./services/job-runner.service"
import { QueueService } from "./services/queue.service"
import { SharedQueueModule } from "./shared-queue.module"

type ProcessorClass = new (...args: any[]) => BaseQueueProcessor

const findProcessorClass = (
  dynamicModule: ReturnType<typeof SharedQueueModule.forRoot>,
  name: string,
) =>
  (dynamicModule.providers ?? []).find(
    (provider) => typeof provider === "function" && provider.name === name,
  ) as ProcessorClass

describe("SharedQueueModule", () => {
  const telemetry = { tracer: {} } as unknown as Telemetry

  afterEach(() => {
    jest.restoreAllMocks()
  })

  describe("forRoot", () => {
    it("registers only the default queue without options", () => {
      const registerQueue = jest.spyOn(BullModule, "registerQueue")

      SharedQueueModule.forRoot()

      expect(registerQueue).toHaveBeenCalledWith({ name: DEFAULT_QUEUE })
    })

    it("registers one queue per definition plus the default", () => {
      const registerQueue = jest.spyOn(BullModule, "registerQueue")

      SharedQueueModule.forRoot({
        queues: [{ name: "sync", concurrency: 50 }, { name: "notifications" }],
      })

      expect(registerQueue).toHaveBeenCalledWith(
        { name: DEFAULT_QUEUE },
        { name: "sync" },
        { name: "notifications" },
      )
    })

    it("threads telemetry into every queue registration", () => {
      const registerQueue = jest.spyOn(BullModule, "registerQueue")

      SharedQueueModule.forRoot({ queues: [{ name: "sync" }], telemetry })

      expect(registerQueue).toHaveBeenCalledWith(
        { name: DEFAULT_QUEUE, telemetry },
        { name: "sync", telemetry },
      )
    })

    it("provides one processor class per named queue", () => {
      const dynamicModule = SharedQueueModule.forRoot({
        queues: [{ name: "sync" }, { name: "notifications" }],
      })

      const providerNames = (dynamicModule.providers ?? [])
        .filter((provider) => typeof provider === "function")
        .map((provider) => (provider as ProcessorClass).name)

      expect(providerNames).toContain("QueueProcessor_default")
      expect(providerNames).toContain("QueueProcessor_sync")
      expect(providerNames).toContain("QueueProcessor_notifications")
    })

    const processorNames = (
      dynamicModule: ReturnType<typeof SharedQueueModule.forRoot>,
    ) =>
      (dynamicModule.providers ?? [])
        .filter((provider) => typeof provider === "function")
        .map((provider) => (provider as ProcessorClass).name)
        .filter((name) => name.startsWith("QueueProcessor_"))

    it("starts no worker in a process that only enqueues", () => {
      const registerQueue = jest.spyOn(BullModule, "registerQueue")

      const dynamicModule = SharedQueueModule.forRoot({
        workers: false,
        queues: [{ name: "sync" }],
      })

      expect(processorNames(dynamicModule)).toEqual([])
      expect(registerQueue).toHaveBeenCalledWith(
        { name: DEFAULT_QUEUE },
        { name: "sync" },
      )
    })

    it("lets a queue opt in or out of the process's workers", () => {
      expect(
        processorNames(
          SharedQueueModule.forRoot({
            workers: false,
            queues: [{ name: "sync", worker: true }, { name: "notifications" }],
          }),
        ),
      ).toEqual(["QueueProcessor_sync"])

      expect(
        processorNames(
          SharedQueueModule.forRoot({
            queues: [
              { name: "sync", worker: false },
              { name: "notifications" },
            ],
          }),
        ),
      ).toEqual(["QueueProcessor_default", "QueueProcessor_notifications"])
    })

    it("names the default queue as configured", () => {
      const registerQueue = jest.spyOn(BullModule, "registerQueue")

      const dynamicModule = SharedQueueModule.forRoot({
        defaultQueueName: "main",
        queues: [{ name: "sync" }],
      })

      expect(registerQueue).toHaveBeenCalledWith(
        { name: "main" },
        { name: "sync" },
      )
      expect(processorNames(dynamicModule)).toEqual([
        "QueueProcessor_main",
        "QueueProcessor_sync",
      ])
      expect(() =>
        SharedQueueModule.forRoot({
          defaultQueueName: "main",
          queues: [{ name: "main" }],
        }),
      ).toThrow(/"main" is reserved/)
    })

    it("applies default job options, the queue's own first", () => {
      const registerQueue = jest.spyOn(BullModule, "registerQueue")
      const moduleDefaults = { removeOnComplete: { age: 3600 } }
      const syncDefaults = { attempts: 5 }

      SharedQueueModule.forRoot({
        defaultJobOptions: moduleDefaults,
        queues: [
          { name: "sync", defaultJobOptions: syncDefaults },
          { name: "notifications" },
        ],
      })

      expect(registerQueue).toHaveBeenCalledWith(
        { name: DEFAULT_QUEUE, defaultJobOptions: moduleDefaults },
        { name: "sync", defaultJobOptions: syncDefaults },
        { name: "notifications", defaultJobOptions: moduleDefaults },
      )
    })

    it("rejects a queue named like the default queue", () => {
      expect(() =>
        SharedQueueModule.forRoot({ queues: [{ name: DEFAULT_QUEUE }] }),
      ).toThrow(/reserved/)
    })

    it("rejects duplicate queue definitions", () => {
      expect(() =>
        SharedQueueModule.forRoot({
          queues: [{ name: "sync" }, { name: "sync" }],
        }),
      ).toThrow(/sync/)
    })
  })

  describe("forRootAsync", () => {
    it("registers queues with a telemetry-forwarding factory", () => {
      const registerQueueAsync = jest.spyOn(BullModule, "registerQueueAsync")

      SharedQueueModule.forRootAsync({
        queues: [{ name: "sync" }],
        useFactory: () => ({ telemetry }),
      })

      const configs = registerQueueAsync.mock.calls[0]
      expect(configs.map((config) => config.name)).toEqual([
        DEFAULT_QUEUE,
        "sync",
      ])

      for (const config of configs) {
        expect(config.useFactory!({ telemetry })).toEqual({ telemetry })
        expect(config.useFactory!(undefined)).toEqual({})
        expect(config.useFactory!({})).toEqual({})
      }
    })

    it("keeps the static options out of the factory", () => {
      const registerQueueAsync = jest.spyOn(BullModule, "registerQueueAsync")
      const defaultJobOptions = { removeOnComplete: { age: 3600 } }

      const dynamicModule = SharedQueueModule.forRootAsync({
        defaultQueueName: "main",
        workers: false,
        controller: false,
        defaultJobOptions,
        queues: [{ name: "sync", worker: true }],
        useFactory: () => ({ telemetry }),
      })

      const configs = registerQueueAsync.mock.calls[0]
      expect(configs.map((config) => config.name)).toEqual(["main", "sync"])
      for (const config of configs) {
        expect(config.useFactory!({ telemetry })).toEqual({
          telemetry,
          defaultJobOptions,
        })
      }
      expect(dynamicModule.controllers).toEqual([])
      expect(
        (dynamicModule.providers ?? [])
          .filter((provider) => typeof provider === "function")
          .map((provider) => (provider as ProcessorClass).name)
          .filter((name) => name.startsWith("QueueProcessor_")),
      ).toEqual(["QueueProcessor_sync"])
    })
  })

  describe("wiring", () => {
    const createMockQueue = () =>
      ({
        add: jest.fn(),
        addBulk: jest.fn(),
        getActive: jest.fn().mockResolvedValue([]),
        getJobSchedulers: jest.fn().mockResolvedValue([]),
        removeJobScheduler: jest.fn(),
        upsertJobScheduler: jest.fn(),
      }) as unknown as Queue

    const compileModule = async (
      dynamicModule: ReturnType<typeof SharedQueueModule.forRoot>,
      queueNames: string[],
    ) => {
      let builder = Test.createTestingModule({ imports: [dynamicModule] })
      for (const name of queueNames) {
        builder = builder
          .overrideProvider(getQueueToken(name))
          .useValue(createMockQueue())
      }
      return builder.compile()
    }

    it("resolves QueueService and per-queue processors with forRoot", async () => {
      const dynamicModule = SharedQueueModule.forRoot({
        queues: [{ name: "sync" }],
      })
      const testingModule = await compileModule(dynamicModule, [
        DEFAULT_QUEUE,
        "sync",
      ])

      expect(testingModule.get(QueueService)).toBeInstanceOf(QueueService)
      expect(
        testingModule.get(
          findProcessorClass(dynamicModule, "QueueProcessor_default"),
        ),
      ).toBeInstanceOf(BaseQueueProcessor)
      expect(
        testingModule.get(
          findProcessorClass(dynamicModule, "QueueProcessor_sync"),
        ),
      ).toBeInstanceOf(BaseQueueProcessor)
    })

    it("resolves QueueService and per-queue processors with forRootAsync", async () => {
      const dynamicModule = SharedQueueModule.forRootAsync({
        queues: [{ name: "sync" }],
        useFactory: () => ({}),
      })
      const testingModule = await compileModule(dynamicModule, [
        DEFAULT_QUEUE,
        "sync",
      ])

      expect(testingModule.get(QueueService)).toBeInstanceOf(QueueService)
      expect(
        testingModule.get(
          findProcessorClass(dynamicModule, "QueueProcessor_default"),
        ),
      ).toBeInstanceOf(BaseQueueProcessor)
    })

    describe.each([
      [
        "forRoot",
        (controller?: boolean) =>
          SharedQueueModule.forRoot({ workers: false, controller }),
      ],
      [
        "forRootAsync",
        (controller?: boolean) =>
          SharedQueueModule.forRootAsync({
            workers: false,
            controller,
            useFactory: () => ({}),
          }),
      ],
    ])("POST /queue/add with %s", (_form, createModule) => {
      it.each([
        [404, undefined],
        [404, false],
        [201, true],
      ])("answers %i when `controller` is %s", async (status, controller) => {
        const testingModule = await compileModule(createModule(controller), [
          DEFAULT_QUEUE,
        ])
        const add = jest
          .spyOn(testingModule.get(QueueService), "add")
          .mockResolvedValue(undefined as never)
        const app = testingModule.createNestApplication()
        await app.init()

        try {
          await request(app.getHttpServer() as App)
            .post("/queue/add")
            .send({ name: "refresh" })
            .expect(status)
        } finally {
          await app.close()
        }

        expect(add).toHaveBeenCalledTimes(controller ? 1 : 0)
      })
    })

    it("gives the default queue's worker the module concurrency under a custom name", async () => {
      const dynamicModule = SharedQueueModule.forRoot({
        defaultQueueName: "main",
        concurrency: 12,
        queues: [{ name: "sync" }],
      })
      const testingModule = await compileModule(dynamicModule, ["main", "sync"])

      testingModule.get(
        findProcessorClass(dynamicModule, "QueueProcessor_main"),
      )

      expect(
        Reflect.getMetadata(
          WORKER_METADATA_KEY,
          findProcessorClass(dynamicModule, "QueueProcessor_main"),
        ),
      ).toEqual({ concurrency: 12 })
      expect(
        Reflect.getMetadata(
          WORKER_METADATA_KEY,
          findProcessorClass(dynamicModule, "QueueProcessor_sync"),
        ),
      ).toBeUndefined()
    })

    it("runs registered jobs in a process without workers", async () => {
      const dynamicModule = SharedQueueModule.forRoot({
        workers: false,
        controller: false,
        returnValues: true,
      })
      const testingModule = await compileModule(dynamicModule, [DEFAULT_QUEUE])
      const process = jest.fn().mockResolvedValue("done")
      await testingModule
        .get(QueueService)
        .register({ name: "refresh", process })
      const job = { name: "refresh" } as never

      await expect(
        testingModule.get(JobRunnerService).run(DEFAULT_QUEUE, job),
      ).resolves.toBe("done")
      expect(process).toHaveBeenCalledWith(job, undefined)
    })
  })
})
