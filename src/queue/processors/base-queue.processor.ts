import { WorkerHost } from "@nestjs/bullmq"
import { Logger, OnApplicationBootstrap } from "@nestjs/common"
import { Job, JobsOptions, Queue } from "bullmq"
import {
  JobRegistration,
  JobRegistryService,
} from "../services/job-registry.service"
import { JobRunnerService } from "../services/job-runner.service"

const CRON_JOB_RETENTION = {
  removeOnComplete: { count: 100 },
  removeOnFail: { age: 7 * 24 * 3600, count: 1000 },
} satisfies JobsOptions

export abstract class BaseQueueProcessor
  extends WorkerHost
  implements OnApplicationBootstrap
{
  protected abstract readonly queueName: string
  private readonly logger = new Logger(BaseQueueProcessor.name)
  /**
   * Schedulers found on this queue for jobs that now belong to another queue
   * and have no scheduler there yet, by job name.
   */
  private readonly leftSchedulers = new Map<string, string[]>()

  constructor(
    protected readonly registry: JobRegistryService,
    protected readonly queue: Queue,
    protected readonly runner: JobRunnerService,
  ) {
    super()
  }

  /**
   * Schedulers are synced once the whole application has started: every job
   * is registered by then, and a release that fails to start leaves the
   * schedulers of the running one untouched.
   */
  async onApplicationBootstrap() {
    this.registry.onRegister((job) => this.syncSchedulers(job))
    this.registry.onScheduled((name) => this.removeLeftSchedulers(name))
    await this.syncSchedulers()
  }

  process(job: Job, token?: string) {
    return this.runner.run(this.queueName, job, token)
  }

  /**
   * @param only the single job to sync; every job the module knows otherwise
   */
  private async syncSchedulers(only?: JobRegistration) {
    const schedulers = await this.queue.getJobSchedulers()

    const missingCount = schedulers.filter((scheduler) => !scheduler).length
    if (missingCount > 0) {
      this.logger.warn(
        `[${this.queueName}] Skipping ${missingCount} BullMQ scheduler(s) with missing metadata (check Redis eviction policy)`,
      )
    }

    const outdated: string[] = []
    const left = new Map<string, string[]>()
    for (const scheduler of schedulers) {
      // A scheduler whose Redis hash is gone is listed without a name. Its key
      // is the name of its job.
      const name = scheduler?.name ?? scheduler?.key
      if (!name || (only && name !== only.name)) continue

      const registration = this.registry.getJob(name)
      if (!registration) continue

      if (registration.queue !== this.queueName) {
        left.set(name, [...(left.get(name) ?? []), scheduler.key])
      } else if (registration.cron && scheduler.pattern !== registration.cron) {
        outdated.push(scheduler.key)
      }
    }

    await this.removeSchedulers(outdated)

    const ownCronJobs = (only ? [only] : this.registry.getJobs()).filter(
      (job) => job.queue === this.queueName && job.cron,
    )
    const opts = this.cronRunOptions()

    await Promise.all(
      ownCronJobs.map(async ({ name, cron, data }) => {
        await this.queue.upsertJobScheduler(
          name,
          { pattern: cron },
          { name, ...(data !== undefined && { data }), opts },
        )
        await this.registry.markScheduled(name)
      }),
    )

    await this.releaseLeftSchedulers(left)
  }

  /**
   * A scheduler left here by a job that moved to another queue is that job's
   * only schedule until the other queue has one. It is removed at that point
   * and not before, so a process that stops halfway leaves every job
   * scheduled.
   */
  private async releaseLeftSchedulers(left: Map<string, string[]>) {
    const keysByQueue = new Map<string, Promise<Set<string>>>()
    const keysOf = (queueName: string) => {
      const keys =
        keysByQueue.get(queueName) ?? this.registry.schedulerKeys(queueName)
      keysByQueue.set(queueName, keys)
      return keys
    }

    await Promise.all(
      [...left].map(async ([name, keys]) => {
        // Recorded before the check: a job scheduled on its own queue while
        // the check runs removes what is recorded here.
        this.leftSchedulers.set(name, keys)

        const registration = this.registry.getJob(name)
        const isReplaced =
          !!registration &&
          (await this.registry
            .isScheduledOnItsQueue(registration, keysOf)
            .catch((error) => {
              this.logger.warn(
                `[${this.queueName}] Could not check the scheduler of "${name}" on queue "${registration.queue}": ${String(error)}`,
              )
              return false
            }))
        if (isReplaced) await this.removeLeftSchedulers(name)
      }),
    )
  }

  private async removeLeftSchedulers(name: string) {
    const keys = this.leftSchedulers.get(name)
    if (!keys) return

    this.leftSchedulers.delete(name)
    await this.removeSchedulers(keys)
  }

  private async removeSchedulers(keys: string[]) {
    const removals = await Promise.allSettled(
      keys.map((key) => this.queue.removeJobScheduler(key)),
    )
    removals.forEach((removal, index) => {
      if (removal.status === "rejected") {
        this.logger.warn(
          `[${this.queueName}] Could not remove stale scheduler "${keys[index]}": ${String(removal.reason)}`,
        )
      }
    })
  }

  /**
   * Cron runs keep the retention the queue declares for its jobs. Without one
   * they get a bounded retention, so a frequent schedule does not grow Redis
   * memory without bound.
   */
  private cronRunOptions(): JobsOptions {
    const { removeOnComplete, removeOnFail } =
      this.queue.defaultJobOptions ?? {}

    return {
      removeOnComplete: removeOnComplete ?? CRON_JOB_RETENTION.removeOnComplete,
      removeOnFail: removeOnFail ?? CRON_JOB_RETENTION.removeOnFail,
    }
  }
}
