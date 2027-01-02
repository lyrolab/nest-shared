import { DataSource, DataSourceOptions, MigrationInterface } from "typeorm"

// How TypeORM reads the timestamp of a migration.
const timestampOf = (name: string) => parseInt(name.slice(-13), 10)

class MigrationLoader extends DataSource {
  async load(): Promise<MigrationInterface[]> {
    await this.buildMetadatas()
    return this.migrations
  }
}

export function assertUniqueTimestamps(migrations: MigrationInterface[]): void {
  // A set of names, because a glob can match both the source and the compiled file of one migration.
  const namesByTimestamp = new Map<number, Set<string>>()
  for (const migration of migrations) {
    const name = migration.name || migration.constructor.name
    const timestamp = timestampOf(name)
    if (!timestamp) continue
    const names = namesByTimestamp.get(timestamp) ?? new Set()
    namesByTimestamp.set(timestamp, names.add(name))
  }

  const conflicts = [...namesByTimestamp]
    .filter(([, names]) => names.size > 1)
    .map(
      ([timestamp, names]) => `- ${timestamp}: ${[...names].sort().join(", ")}`,
    )
  if (conflicts.length > 0) {
    throw new Error(
      `Migrations share a timestamp, so their order is undefined:\n${conflicts.join("\n")}`,
    )
  }
}

/**
 * Throws when two migrations have the same timestamp. Takes what TypeORM's `migrations`
 * option takes, loads it as TypeORM does and never connects to a database.
 */
export async function assertUniqueMigrationTimestamps(
  migrations: DataSourceOptions["migrations"],
): Promise<void> {
  assertUniqueTimestamps(
    await new MigrationLoader({ type: "postgres", migrations }).load(),
  )
}
