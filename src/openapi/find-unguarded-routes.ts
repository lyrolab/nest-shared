import { INestApplication, InjectionToken } from "@nestjs/common"
import { GUARDS_METADATA, METHOD_METADATA } from "@nestjs/common/constants"
import {
  APP_GUARD,
  ApplicationConfig,
  MetadataScanner,
  ModulesContainer,
} from "@nestjs/core"
import { InstanceWrapper } from "@nestjs/core/injector/instance-wrapper"
import { Module } from "@nestjs/core/injector/module"
import { IS_PUBLIC_KEY } from "../auth/decorators/public.decorator"

// Matched by name, because `@nestjs/throttler` is an optional peer dependency.
const RATE_LIMITERS = ["ThrottlerGuard", "RateLimitGuard"]

type Target = (...args: unknown[]) => unknown

function controlsAccess(guard: unknown): boolean {
  let type: unknown = typeof guard === "function" ? guard : guard?.constructor
  while (typeof type === "function" && type !== Function.prototype) {
    if (RATE_LIMITERS.includes(type.name)) return false
    type = Object.getPrototypeOf(type)
  }
  return true
}

function findInImports(
  module: Module,
  token: InjectionToken,
  visited = new Set<Module>(),
  reExportedOnly = false,
): InstanceWrapper | undefined {
  for (const imported of module.imports) {
    if (visited.has(imported)) continue
    if (reExportedOnly && !module.exports.has(imported.metatype)) continue
    visited.add(imported)
    const provider = imported.exports.has(token)
      ? imported.providers.get(token)
      : undefined
    const found = provider ?? findInImports(imported, token, visited, true)
    if (found) return found
  }
  return undefined
}

/** The instance or the class of a guard, or `undefined` when only running its factory would tell. */
function resolveGuard(wrapper: InstanceWrapper): unknown {
  const { host, inject, isAlias, isNotMetatype, metatype } = wrapper
  const instance: unknown = wrapper.instance
  if (isAlias && host) {
    const token = inject?.[0] as InjectionToken
    const target = host.providers.get(token) ?? findInImports(host, token)
    return target && resolveGuard(target)
  }
  if (instance instanceof Promise) return undefined
  return instance ?? (isNotMetatype ? undefined : metatype)
}

function globalGuards(app: INestApplication) {
  // Nest exposes neither the global guards nor, in preview mode, their instances.
  const { config } = app as unknown as { config: ApplicationConfig }
  const providers = [...app.get(ModulesContainer).values()]
    .flatMap((module) => [...module.providers, ...module.injectables])
    .filter(([token]) => String(token).startsWith(APP_GUARD))
    .map(([, wrapper]) => ({ wrapper, guard: resolveGuard(wrapper) }))

  return {
    guards: [
      ...config
        .getGlobalGuards()
        .filter((guard: unknown) => guard && !(guard instanceof Promise)),
      ...providers.flatMap(({ guard }) => guard ?? []),
    ],
    unresolvedIn: providers
      .filter(({ guard }) => !guard)
      .map(({ wrapper }) => wrapper.host?.name ?? "unknown module"),
  }
}

const isGuarded = (target: Target) =>
  ((Reflect.getMetadata(GUARDS_METADATA, target) ?? []) as unknown[]).some(
    controlsAccess,
  )

const isPublic = (handler: Target, controller: Target) =>
  Boolean(
    Reflect.getMetadata(IS_PUBLIC_KEY, handler) ??
    Reflect.getMetadata(IS_PUBLIC_KEY, controller),
  )

export type GlobalGuardOptions = {
  /**
   * Whether an `APP_GUARD` built by a factory controls access. Preview mode does not run
   * factories, so it cannot tell such a guard from a rate limiter.
   */
  factoryGuardsControlAccess?: boolean
}

export function findUnguardedRoutes(
  app: INestApplication,
  { factoryGuardsControlAccess }: GlobalGuardOptions = {},
): string[] {
  const { guards, unresolvedIn } = globalGuards(app)
  if (guards.some(controlsAccess)) return []
  if (unresolvedIn.length > 0 && factoryGuardsControlAccess) return []

  const scanner = new MetadataScanner()
  const controllers = new Set(
    [...app.get(ModulesContainer).values()].flatMap((module) =>
      [...module.controllers.values()].map(
        ({ metatype }) => metatype as Target,
      ),
    ),
  )

  const routes = [...controllers].flatMap((controller) => {
    if (isGuarded(controller)) return []
    const prototype = controller.prototype as Record<string, Target>
    return scanner
      .getAllMethodNames(prototype)
      .filter((name) => {
        const handler = prototype[name]
        return (
          Reflect.hasMetadata(METHOD_METADATA, handler) &&
          !isGuarded(handler) &&
          !isPublic(handler, controller)
        )
      })
      .map(
        (name) =>
          `${controller.name}.${name}() has no guard: add one, or mark the route @Public()`,
      )
  })

  if (
    routes.length === 0 ||
    unresolvedIn.length === 0 ||
    factoryGuardsControlAccess === false
  ) {
    return routes
  }
  return [
    `The APP_GUARD of ${unresolvedIn.join(", ")} comes from a factory that cannot be evaluated here: provide it with \`useClass\`, or set \`factoryGuardsControlAccess\` to say whether it controls access (true) or not, like a rate limiter (false)`,
    ...routes,
  ]
}
