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

    const staleSchedulers = schedulers.filter((scheduler) => {
      if (!scheduler?.name) return false
      if (only && scheduler.name !== only.name) return false
      const registration = this.registry.getJob(scheduler.name)
      if (!registration) return false
      if (registration.queue !== this.queueName) return true
      return !!registration.cron && scheduler.pattern !== registration.cron
    })

    const removals = await Promise.allSettled(
      staleSchedulers.map((scheduler) =>
        this.queue.removeJobScheduler(scheduler.key),
      ),
    )
    removals.forEach((removal, index) => {
      if (removal.status === "rejected") {
        this.logger.warn(
          `[${this.queueName}] Could not remove stale scheduler "${staleSchedulers[index].key}": ${String(removal.reason)}`,
        )
      }
    })

    const ownCronJobs = (only ? [only] : this.registry.getJobs()).filter(
      (job) => job.queue === this.queueName && job.cron,
    )
    const opts = this.cronRunOptions()

    await Promise.all(
      ownCronJobs.map(({ name, cron, data }) =>
        this.queue.upsertJobScheduler(
          name,
          { pattern: cron },
          { name, ...(data !== undefined && { data }), opts },
        ),
      ),
    )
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
