import {
  DynamicModule,
  ForwardReference,
  InjectionToken,
  ModuleMetadata,
  Type,
} from "@nestjs/common"
import { MODULE_METADATA } from "@nestjs/common/constants"
import { NestContainer } from "@nestjs/core"
import { EventEmitterModule } from "@nestjs/event-emitter"
import { Test, TestingModuleBuilder } from "@nestjs/testing"
import { trackEventListeners } from "./event-listeners"
import { createMock } from "./helpers/create-mock"
import { loadMockFunction, MockFunctionFactory } from "./helpers/mock-function"

type ModuleImport = NonNullable<ModuleMetadata["imports"]>[number]

export type CreateTestingModuleOptions = {
  /** Creates the mock functions, e.g. `vi.fn`. Found automatically under Jest and Vitest. */
  mockFn?: MockFunctionFactory
}

async function importsEventEmitter(
  imports: ModuleImport[],
  visited = new Set<unknown>(),
): Promise<boolean> {
  for (const entry of imports) {
    const imported = (await entry) as
      | Type
      | DynamicModule
      | ForwardReference<() => Type>
      | undefined
    if (!imported || visited.has(imported)) continue
    visited.add(imported)

    const dynamic = "module" in imported ? imported : undefined
    const type =
      dynamic?.module ??
      ("forwardRef" in imported ? imported.forwardRef() : (imported as Type))
    if (type === EventEmitterModule) return true

    const declared = (Reflect.getMetadata(MODULE_METADATA.IMPORTS, type) ??
      []) as ModuleImport[]
    if (
      await importsEventEmitter(
        [...(dynamic?.imports ?? []), ...declared],
        visited,
      )
    ) {
      return true
    }
  }
  return false
}

class NoEventEmitterModule {}

const eventEmitterUnlessImported = async (
  imports: ModuleImport[],
): Promise<DynamicModule> =>
  (await importsEventEmitter(imports))
    ? { module: NoEventEmitterModule }
    : EventEmitterModule.forRoot()

/**
 * `Test.createTestingModule()` that mocks the providers the module does not have, except
 * EventEmitter2: it is always real, and `waitForEventListeners()` can wait for its listeners.
 */
export function createTestingModule(
  metadata: ModuleMetadata,
  { mockFn }: CreateTestingModuleOptions = {},
): TestingModuleBuilder {
  const imports = metadata.imports ?? []
  const builder = Test.createTestingModule({
    ...metadata,
    imports: [...imports, eventEmitterUnlessImported(imports)],
  })
  const { container } = builder as unknown as { container: NestContainer }
  const compile = builder.compile.bind(builder)

  builder.compile = async (options) => {
    const createMockFunction = mockFn ?? (await loadMockFunction())
    const mocks = new Map<InjectionToken, object>()

    builder.useMocker((token) => {
      if (token === undefined) return undefined
      const existing = mocks.get(token)
      if (existing) return existing
      // Nest also calls the mocker when a provider the module has cannot be created.
      const isRegistered = [...container.getModules().values()].some((module) =>
        module.providers.has(token),
      )
      if (isRegistered) return undefined
      const mock = createMock(token, createMockFunction)
      mocks.set(token, mock)
      return mock
    })

    const module = await compile(options)
    trackEventListeners(module)
    return module
  }
  return builder
}
