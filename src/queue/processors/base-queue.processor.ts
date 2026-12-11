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
    if (!registration?.instance) return

    // A job enqueued before its processor moved to another queue still arrives
    // here: it runs where it arrives, so a queue change loses no job.
    if (registration.queue !== this.queueName && job.repeatJobKey) {
      await this.removeLeftoverScheduler(job.repeatJobKey)
    }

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

  /**
   * A cron run that arrives on a queue its job no longer belongs to proves a
   * scheduler is still producing runs here: a process running the previous
   * release wrote it back, or a BullMQ release older than the installed one
   * re-added it when it picked up a waiting run.
   */
  private async removeLeftoverScheduler(schedulerKey: string) {
    try {
      await this.queue.removeJobScheduler(schedulerKey)
    } catch (error) {
      console.warn(
        `[${this.queueName}] Could not remove leftover scheduler "${schedulerKey}"`,
        error,
      )
    }
  }

  /**
   * A cron run is skipped while another run of the same job is active on any
   * queue of the module, so a job that changes queue never overlaps itself.
   */
  private async shouldProcessJob(job: Job) {
    if (!job.repeatJobKey) return true

    const activeRunsPerQueue = await Promise.all(
      [...this.registry.getQueues()].map(async ([queueName, queue]) => {
        const activeJobs = await queue.getActive()
        return activeJobs.filter(
          (activeJob: Job) =>
            activeJob.name === job.name &&
            // Scheduler job ids repeat across queues, so only the run on this
            // queue with this id is the job itself.
            !(queueName === this.queueName && activeJob.id === job.id),
        ) as Job[]
      }),
    )

    return activeRunsPerQueue.every((activeRuns) => activeRuns.length === 0)
  }
}
