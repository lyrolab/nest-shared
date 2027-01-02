export type MockFunctionFactory = () => (...args: any[]) => unknown

type JestModule = { jest: { fn: MockFunctionFactory } }
type VitestModule = { vi: { fn: MockFunctionFactory } }

// TypeScript compiles `import()` to `require()` here, and Vitest refuses to be required.
// eslint-disable-next-line typescript/no-implied-eval
const importModule = new Function("specifier", "return import(specifier)") as (
  specifier: string,
) => Promise<VitestModule>

function loadJest(): JestModule | undefined {
  try {
    // Jest serves this module itself, without globals too. Anywhere else, loading it throws.
    // eslint-disable-next-line typescript/no-require-imports
    return require("@jest/globals") as JestModule
  } catch {
    return undefined
  }
}

/** `jest.fn` under Jest and `vi.fn` under Vitest, whether or not the runner exposes globals. */
export async function loadMockFunction(): Promise<MockFunctionFactory> {
  const jestModule = loadJest()
  if (jestModule) return () => jestModule.jest.fn()
  try {
    const { vi } = await importModule("vitest")
    return () => vi.fn()
  } catch (cause) {
    throw new Error(
      "Could not load the mock functions of Jest or Vitest: pass `mockFn` to createTestingModule()",
      { cause },
    )
  }
}
