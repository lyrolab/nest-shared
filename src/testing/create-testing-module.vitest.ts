import {
  createTestingModule,
  waitForEventListeners,
} from "@lyrolab/nest-shared/testing"
import { EventEmitter2, OnEvent } from "@nestjs/event-emitter"
import { expect, it, vi } from "vitest"

const PAYMENT_CLIENT = "PAYMENT_CLIENT"
const handled: string[] = []

class OrderListener {
  @OnEvent("order.created")
  async onCreated(id: string) {
    await new Promise((resolve) => setTimeout(resolve, 10))
    handled.push(id)
  }
}

const orderProvider = {
  provide: "ORDER",
  inject: [PAYMENT_CLIENT],
  useFactory: (client: object) => client,
}

it("mocks with Vitest and waits for the listeners", async () => {
  const module = await createTestingModule({
    providers: [OrderListener, orderProvider],
  }).compile()
  await module.init()

  const client = module.get<{ charge: () => void }>("ORDER")
  expect(vi.isMockFunction(client.charge)).toBe(true)

  module.get(EventEmitter2).emit("order.created", "1")
  expect(handled).toEqual([])
  await waitForEventListeners(module)
  expect(handled).toEqual(["1"])
  await module.close()
})
