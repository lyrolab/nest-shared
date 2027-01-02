import { InjectionToken } from "@nestjs/common"
import { MockFunctionFactory } from "./mock-function"

/** An instance of the class whose methods are mocks and whose accessors are plain properties. */
function mockClass(
  type: { prototype: object },
  mockFn: MockFunctionFactory,
): object {
  const mock = Object.create(type.prototype) as object
  for (
    let prototype = type.prototype;
    prototype && prototype !== Object.prototype;
    prototype = Object.getPrototypeOf(prototype) as object
  ) {
    for (const [name, descriptor] of Object.entries(
      Object.getOwnPropertyDescriptors(prototype),
    )) {
      if (name === "constructor" || Object.hasOwn(mock, name)) continue
      Object.defineProperty(mock, name, {
        value: typeof descriptor.value === "function" ? mockFn() : undefined,
        configurable: true,
        enumerable: true,
        writable: true,
      })
    }
  }
  return mock
}

/** A string or symbol token says nothing of its value, so any property read is a mock. */
function mockAnything(mockFn: MockFunctionFactory): object {
  const mocks: Record<string | symbol, unknown> = {}
  return new Proxy(mocks, {
    get(target, property) {
      // A promise-like `then` would make `await` hang on the mock.
      if (typeof property === "string" && property !== "then") {
        target[property] ??= mockFn()
      }
      return target[property]
    },
  })
}

export function createMock(
  token: InjectionToken,
  mockFn: MockFunctionFactory,
): object {
  return typeof token === "function"
    ? mockClass(token, mockFn)
    : mockAnything(mockFn)
}
