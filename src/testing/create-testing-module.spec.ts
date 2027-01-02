import { forwardRef, Module } from "@nestjs/common"
import { EventEmitter2, EventEmitterModule } from "@nestjs/event-emitter"
import { Test, TestingModule } from "@nestjs/testing"
import { createTestingModule, waitForEventListeners } from "."
import {
  DeferredListener,
  DeferredRequestScopedListener,
  later,
  OrderListener,
  OrderRepository,
  OrderService,
  PAYMENT_CLIENT,
  PaymentClient,
  requestScopedHandled,
  RequestScopedListener,
} from "./testing-app.fixture"

describe("createTestingModule", () => {
  let module: TestingModule | undefined

  afterEach(async () => {
    await module?.close()
    module = undefined
  })

  it("mocks the methods of a missing class without running its code", async () => {
    module = await createTestingModule({ providers: [OrderService] }).compile()

    const repository = module.get(OrderRepository)
    expect(repository).toBeInstanceOf(OrderRepository)
    expect(jest.isMockFunction(repository.save)).toBe(true)
    expect(repository.url).toBeUndefined()
    Object.assign(repository, { url: "set" })
    expect(module.get(OrderService).repository).toBe(repository)
    expect(repository.url).toBe("set")
  })

  it("mocks whatever is read from a missing string token", async () => {
    module = await createTestingModule({ providers: [OrderService] }).compile()

    const payments = module.get<PaymentClient>(PAYMENT_CLIENT)
    jest.mocked(payments.charge).mockResolvedValue("receipt")

    await expect(module.get(OrderService).payments.charge(1)).resolves.toBe(
      "receipt",
    )
    await expect(Promise.resolve(payments)).resolves.toBe(payments)
  })

  it("keeps the overrides of Nest's builder", async () => {
    const repository = { save: jest.fn() }
    module = await createTestingModule({
      providers: [OrderService, OrderRepository],
    })
      .overrideProvider(OrderRepository)
      .useValue(repository)
      .compile()

    expect(module.get(OrderService).repository).toBe(repository)
  })

  it("reports a provider that fails instead of mocking it", async () => {
    await expect(
      createTestingModule({
        providers: [
          OrderService,
          {
            provide: OrderRepository,
            useFactory: () => {
              throw new Error("broken factory")
            },
          },
        ],
      }).compile(),
    ).rejects.toThrow("broken factory")
  })

  describe("events", () => {
    const providers = [OrderService, OrderListener]

    it("waits for the listeners, and for those they trigger", async () => {
      module = await createTestingModule({ providers }).compile()
      await module.init()

      module.get(OrderService).create("1")
      const { handled } = module.get(OrderListener)
      expect(handled).toEqual([])
      await waitForEventListeners(module)

      expect(module.get(EventEmitter2)).toBeInstanceOf(EventEmitter2)
      expect(handled).toEqual(["created 1", "confirmed 1"])
      await expect(waitForEventListeners(module)).resolves.toBeUndefined()
    })

    it("waits for request-scoped listeners", async () => {
      module = await createTestingModule({
        providers: [OrderService, RequestScopedListener],
      }).compile()
      await module.init()

      module.get(OrderService).create("scoped")
      await waitForEventListeners(module)

      expect(requestScopedHandled).toEqual(["scoped"])
    })

    it("waits through a Nest application", async () => {
      module = await createTestingModule({ providers }).compile()
      const app = module.createNestApplication()
      await app.init()

      module.get(OrderService).create("1")
      await waitForEventListeners(app)

      expect(module.get(OrderListener).handled).toHaveLength(2)
      await app.close()
      module = undefined
    })

    it("waits from the emission of deferred listeners", async () => {
      module = await createTestingModule({
        providers: [DeferredListener],
      }).compile()
      await module.init()
      const { handled } = module.get(DeferredListener)

      module.get(EventEmitter2).emit("deferred")
      expect(handled).toEqual([])
      await waitForEventListeners(module)

      expect(handled.sort()).toEqual(["async", "nextTick", "promisify"])
    })

    it("rejects with the error of a deferred listener", async () => {
      module = await createTestingModule({
        providers: [DeferredListener],
      }).compile()
      await module.init()

      module.get(EventEmitter2).emit("deferred.failed")

      await expect(waitForEventListeners(module)).rejects.toThrow("deferred")
      await expect(waitForEventListeners(module)).resolves.toBeUndefined()
    })

    it("leaves no unhandled rejection once it reported a promisified listener", async () => {
      module = await createTestingModule({
        providers: [DeferredListener],
      }).compile()
      await module.init()
      const onUnhandled = jest.fn()
      process.on("unhandledRejection", onUnhandled)

      try {
        module.get(EventEmitter2).emit("promisified.failed")
        await expect(waitForEventListeners(module)).rejects.toThrow(
          "promisified",
        )
        await later()
      } finally {
        process.off("unhandledRejection", onUnhandled)
      }

      expect(onUnhandled).not.toHaveBeenCalled()
    })

    it("waits for deferred request-scoped listeners", async () => {
      module = await createTestingModule({
        providers: [DeferredRequestScopedListener],
      }).compile()
      await module.init()

      module.get(EventEmitter2).emit("deferred", "deferred scoped")
      await waitForEventListeners(module)

      expect(requestScopedHandled).toContain("deferred scoped")
    })

    it("keeps `off` working with a deferred listener", async () => {
      module = await createTestingModule({ providers }).compile()
      const emitter = module.get(EventEmitter2)
      const listener = jest.fn()

      emitter.on("ping", listener, { async: true })
      emitter.emit("ping", 1)
      await waitForEventListeners(module)
      emitter.off("ping", listener)
      emitter.emit("ping", 2)
      await waitForEventListeners(module)

      expect(listener.mock.calls).toEqual([[1]])
    })

    it("rejects with the error of a listener that does not suppress it", async () => {
      module = await createTestingModule({ providers }).compile()
      await module.init()

      module.get(EventEmitter2).emit("order.failed", "1")

      await expect(waitForEventListeners(module)).rejects.toThrow("failed 1")
      await expect(waitForEventListeners(module)).resolves.toBeUndefined()
    })

    it("keeps `off` working with the original listener", async () => {
      module = await createTestingModule({ providers }).compile()
      const emitter = module.get(EventEmitter2)
      const listener = jest.fn()

      emitter.on("ping", listener)
      emitter.emit("ping")
      emitter.off("ping", listener)
      emitter.emit("ping")

      expect(listener).toHaveBeenCalledTimes(1)
    })

    it("uses the application's own EventEmitterModule, however deep", async () => {
      @Module({ imports: [EventEmitterModule.forRoot({ wildcard: true })] })
      class EventsModule {}
      @Module({ imports: [forwardRef(() => EventsModule)], providers })
      class OrdersModule {}

      module = await createTestingModule({
        imports: [Promise.resolve({ module: OrdersModule })],
      }).compile()
      await module.init()

      const emitters = module.get(EventEmitter2, { strict: false, each: true })
      expect(emitters).toHaveLength(1)
      const listener = jest.fn()
      emitters[0].on("order.*", listener)
      emitters[0].emit("order.created", "1")
      await waitForEventListeners(module)
      expect(listener).toHaveBeenCalledTimes(2)
      expect(module.get(OrderListener, { strict: false }).handled).toHaveLength(
        2,
      )
    })

    it("refuses a mocked EventEmitter2", async () => {
      await expect(
        createTestingModule({
          providers: [
            OrderService,
            { provide: EventEmitter2, useValue: { emit: jest.fn() } },
          ],
        }).compile(),
      ).rejects.toThrow("always uses a real EventEmitter2")
    })

    it("refuses to wait on a module it did not build", async () => {
      module = await Test.createTestingModule({
        imports: [EventEmitterModule.forRoot()],
      }).compile()

      await expect(waitForEventListeners(module)).rejects.toThrow(
        "createTestingModule()",
      )
    })
  })
})
