import { expect, it, jest } from "@jest/globals"
import { createTestingModule } from "."

it("compiles and mocks without the globals of Jest", async () => {
  expect(Reflect.has(globalThis, "expect")).toBe(false)
  await (await createTestingModule({}).compile()).close()

  const module = await createTestingModule({
    providers: [
      {
        provide: "SERVICE",
        inject: ["CLIENT"],
        useFactory: (client: object) => client,
      },
    ],
  }).compile()
  const client = module.get<{ call: () => void }>("SERVICE")
  expect(jest.isMockFunction(client.call)).toBe(true)
  await module.close()
})
