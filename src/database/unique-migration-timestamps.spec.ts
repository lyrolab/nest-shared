import { ConfigModule } from "@nestjs/config"
import { Test } from "@nestjs/testing"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DataSource } from "typeorm"
import {
  assertUniqueMigrationTimestamps,
  SharedDatabaseModule,
  SharedDatabaseModuleOptions,
} from "."

class CreateUsers1700000000000 {
  up = () => Promise.resolve()
  down = () => Promise.resolve()
}
class CreateOrders1700000000000 extends CreateUsers1700000000000 {}
class CreateNotes1700000000001 extends CreateUsers1700000000000 {}
class RenamedCopy extends CreateUsers1700000000000 {
  name = "CreateTags1700000000001"
}

const CONFLICT =
  "- 1700000000000: CreateOrders1700000000000, CreateUsers1700000000000"

describe("assertUniqueMigrationTimestamps", () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "migrations-"))
  })

  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const writeMigration = (file: string, name: string) =>
    writeFileSync(
      join(dir, file),
      `exports.${name} = class ${name} { async up() {} async down() {} }`,
    )

  it("accepts distinct timestamps and no migrations", async () => {
    await expect(
      assertUniqueMigrationTimestamps([
        CreateUsers1700000000000,
        CreateNotes1700000000001,
      ]),
    ).resolves.toBeUndefined()
    await expect(
      assertUniqueMigrationTimestamps(undefined),
    ).resolves.toBeUndefined()
  })

  it("names the migrations of a class list or map that share a timestamp", async () => {
    const migrations = { CreateUsers1700000000000, CreateOrders1700000000000 }

    await expect(assertUniqueMigrationTimestamps(migrations)).rejects.toThrow(
      CONFLICT,
    )
    await expect(
      assertUniqueMigrationTimestamps(Object.values(migrations)),
    ).rejects.toThrow(CONFLICT)
  })

  it("reads the `name` a migration declares, as TypeORM does", async () => {
    await expect(
      assertUniqueMigrationTimestamps([CreateNotes1700000000001, RenamedCopy]),
    ).rejects.toThrow("CreateNotes1700000000001, CreateTags1700000000001")
  })

  it("reads the last 13 characters as TypeORM does", async () => {
    class First170000000000ab extends CreateUsers1700000000000 {}
    class Second170000000000cd extends CreateUsers1700000000000 {}
    class Short1700000000 extends CreateUsers1700000000000 {}
    class Other1700000000 extends CreateUsers1700000000000 {}

    await expect(
      assertUniqueMigrationTimestamps([
        First170000000000ab,
        Second170000000000cd,
      ]),
    ).rejects.toThrow(
      "- 70000000000: First170000000000ab, Second170000000000cd",
    )
    await expect(
      assertUniqueMigrationTimestamps([Short1700000000, Other1700000000]),
    ).resolves.toBeUndefined()
  })

  it("compares the files a glob matches", async () => {
    writeMigration("1700000000000-CreateUsers.js", "CreateUsers1700000000000")
    writeMigration("1700000000000-CreateOrders.js", "CreateOrders1700000000000")

    await expect(
      assertUniqueMigrationTimestamps([join(dir, "*.js")]),
    ).rejects.toThrow(CONFLICT)
  })

  it("counts the source and the compiled file of a migration once", async () => {
    writeMigration("1700000000000-CreateUsers.js", "CreateUsers1700000000000")
    writeMigration("1700000000000-CreateUsers.ts", "CreateUsers1700000000000")
    writeFileSync(join(dir, "1700000000000-CreateUsers.d.ts"), "export {}")

    await expect(
      assertUniqueMigrationTimestamps([
        join(dir, "*.{ts,js}"),
        CreateUsers1700000000000,
      ]),
    ).resolves.toBeUndefined()
  })
})

describe("SharedDatabaseModule.forRoot", () => {
  afterEach(() => jest.restoreAllMocks())

  const compile = (options: SharedDatabaseModuleOptions) =>
    Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          ignoreEnvFile: true,
          load: [() => ({ DATABASE_URL: "postgres://local@localhost/base" })],
        }),
        SharedDatabaseModule.forRoot(options),
      ],
    }).compile()

  it("fails on a shared timestamp before it connects", async () => {
    const initialize = jest.spyOn(DataSource.prototype, "initialize")

    await expect(
      compile({
        entities: [],
        migrations: [CreateUsers1700000000000, CreateOrders1700000000000],
      }),
    ).rejects.toThrow(CONFLICT)
    expect(initialize).not.toHaveBeenCalled()
  })

  it("passes a map of entity classes to TypeORM as an array", async () => {
    class User {}
    jest.spyOn(DataSource.prototype, "initialize").mockImplementation(function (
      this: DataSource,
    ) {
      return Promise.resolve(this)
    })

    const module = await compile({ entities: { User }, migrations: [] })

    expect(module.get(DataSource).options.entities).toEqual([User])
  })
})
