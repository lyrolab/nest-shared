# Testing Module — `@lyrolab/nest-shared/testing`

Helpers for NestJS tests under Jest and Vitest: a testing module that mocks what it lacks, and a way to wait for event listeners.

## Requirements

```bash
npm install @nestjs/event-emitter@^3
npm install -D @nestjs/testing
```

## `createTestingModule()`

Takes the metadata of `Test.createTestingModule()` and returns the same builder, so `overrideProvider()` and the rest work as usual.

```typescript
import { createTestingModule } from "@lyrolab/nest-shared/testing"

const module = await createTestingModule({
  providers: [OrderService],
}).compile()

const payments = module.get(PaymentService)
jest.mocked(payments.charge).mockResolvedValue(receipt)
```

- A dependency the module does not provide is mocked. For a class, every method is a mock function and every accessor is `undefined`. For a string or symbol token, any property read is a mock function.
- A provider the module has is never mocked, so an error in its creation fails the test.
- `EventEmitter2` is always real. `EventEmitterModule.forRoot()` is added unless the module imports it, and mocking the emitter is an error: spy on `emit` instead.

Mock functions come from `jest.fn` or `vi.fn`, with or without globals. Vitest's `vmThreads` pool cannot load them by itself, so pass them:

```typescript
createTestingModule(metadata, { mockFn: () => vi.fn() })
```

## `waitForEventListeners()`

`emit()` discards the promises of `@OnEvent()` listeners, so a listener can still write after the test that triggered it, into the next test's database. Wait for them before clearing it:

```typescript
import { waitForEventListeners } from "@lyrolab/nest-shared/testing"

afterEach(async () => {
  await waitForEventListeners(module)
  await SharedDatabaseModule.clearTestDatabase()
})
```

It takes the module or the application built from `createTestingModule()`, resolves once no listener is running, including the listeners started by other listeners and those deferred with `async` or `nextTick`, and rejects when a listener fails while it waits.

- Nest registers `@OnEvent()` listeners on `module.init()` or `app.init()`, not on `compile()`.
- Nest catches and logs the errors of `@OnEvent()` listeners unless they are declared with `suppressErrors: false`.
- Work a listener starts without awaiting it is not tracked.

## What It Exports

| Export                  | Type     | Description                                                   |
| ----------------------- | -------- | ------------------------------------------------------------- |
| `createTestingModule`   | function | `Test.createTestingModule()` with mocks and a real emitter    |
| `waitForEventListeners` | function | Resolves once no event listener of the application is running |

## Related Modules

- [Database](../database/README.md) — `SharedDatabaseModule.forTest()` and `clearTestDatabase()`
