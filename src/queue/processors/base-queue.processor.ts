import { WorkerHost } from "@nestjs/bullmq"
import { OnModuleInit } from "@nestjs/common"
import { DelayedError, Job, JobsOptions, Queue } from "bullmq"
import { JobRegistryService } from "../services/job-registry.service"

const CRON_JOB_RETENTION: JobsOptions = {
  removeOnComplete: { count: 100 },
  removeOnFail: { age: 7 * 24 * 3600, count: 1000 },
}

export abstract class BaseQueueProcessor
  extends WorkerHost
  implements OnModuleInit
{
  protected abstract readonly queueName: string

  constructor(
    protected readonly registry: JobRegistryService,
    protected readonly queue: Queue,
  ) {
    super()
  }

  async onModuleInit() {
    await this.syncSchedulers()
  }

  async process(job: Job, token?: string) {
    const registration = this.registry.getJob(job.name)
    if (!registration?.instance || registration.queue !== this.queueName) return

    const shouldProcess = await this.shouldProcessJob(job)
    if (!shouldProcess) return

    try {
      await registration.instance.process(job, token)
    } catch (error) {
      if (!(error instanceof DelayedError)) console.error(error)
      // Rethrow so BullMQ marks the job failed and honors attempts/backoff.
      throw error
    }
  }

  private async syncSchedulers() {
    const schedulers = await this.queue.getJobSchedulers()

    const missingCount = schedulers.filter((scheduler) => !scheduler).length
    if (missingCount > 0) {
      console.warn(
        `[${this.queueName}] Skipping ${missingCount} BullMQ scheduler(s) with missing metadata (check Redis eviction policy)`,
      )
    }

    const staleSchedulers = schedulers.filter((scheduler) => {
      if (!scheduler?.name) return false
      const registration = this.registry.getJob(scheduler.name)
      if (!registration) return false
      if (registration.queue !== this.queueName) return true
      return !!registration.cron && scheduler.pattern !== registration.cron
    })

    await Promise.allSettled(
      staleSchedulers.map((scheduler) =>
        this.queue.removeJobScheduler(scheduler.key),
      ),
    )

    const ownCronJobs = this.registry
      .getJobs()
      .filter((job) => job.queue === this.queueName && job.cron)

    await Promise.all(
      ownCronJobs.map(({ name, cron }) =>
        this.queue.upsertJobScheduler(
          name,
          { pattern: cron },
          { name, opts: CRON_JOB_RETENTION },
        ),
      ),
    )
  }

  private async shouldProcessJob(job: Job) {
    if (!job.repeatJobKey) return true

    const activeJobs = await this.queue.getActive()
    const activeJobsOfSameType = activeJobs.filter(
      (activeJob: Job) =>
        activeJob.name === job.name && activeJob.id !== job.id,
    )

    return activeJobsOfSameType.length === 0
  }
}
