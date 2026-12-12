import { Inject, Injectable, Logger, Optional } from "@nestjs/common"
import { DelayedError, Job } from "bullmq"
import { QueueModuleOptions } from "../interfaces/queue-options.interface"
import { QUEUE_MODULE_OPTIONS } from "../queue.constants"
import { JobRegistration, JobRegistryService } from "./job-registry.service"

/**
 * Runs a job the way the module's workers do. The workers call it; a process
 * without workers can call it to run jobs itself, in a test for instance.
 */
@Injectable()
export class JobRunnerService {
  private readonly logger = new Logger(JobRunnerService.name)

  constructor(
    private readonly registry: JobRegistryService,
    @Optional()
    @Inject(QUEUE_MODULE_OPTIONS)
    private readonly options?: Pick<
      QueueModuleOptions,
      "failUnknownJobs" | "logJobFailures"
    >,
  ) {}

  /**
   * @param queueName the queue the job was taken from
   */
  async run(queueName: string, job: Job, token?: string): Promise<unknown> {
    const registration = this.registry.getJob(job.name)
    if (!registration?.instance) {
      if (this.options?.failUnknownJobs) {
        throw new Error(
          `No processor is registered for job "${job.name}" (received on queue "${queueName}")`,
        )
      }
      return
    }

    // A job enqueued before its processor moved to another queue still arrives
    // here: it runs where it arrives, so a queue change loses no job.
    if (registration.queue !== queueName && job.repeatJobKey) {
      await this.removeLeftoverScheduler(queueName, job.repeatJobKey)
    }

    const mayStart = await this.mayStart(queueName, job, registration)
    if (!mayStart) return

    try {
      return await registration.instance.process(job, token)
    } catch (error) {
      const logged = this.options?.logJobFailures ?? true
      if (logged && !(error instanceof DelayedError)) {
        this.logger.error(
          `Job "${job.name}" failed on queue "${queueName}"`,
          error instanceof Error ? error.stack : String(error),
        )
      }
      // Rethrow so BullMQ marks the job failed and honors attempts/backoff.
      throw error
    }
  }

  /**
   * A cron run that arrives on a queue its job no longer belongs to proves a
   * scheduler is still producing runs here: a process running the previous
   * release wrote it back, or a BullMQ release older than the installed one
   * re-added it when it picked up a waiting run.
   */
  private async removeLeftoverScheduler(
    queueName: string,
    schedulerKey: string,
  ) {
    try {
      await this.registry
        .getQueues()
        .get(queueName)
        ?.removeJobScheduler(schedulerKey)
    } catch (error) {
      this.logger.warn(
        `[${queueName}] Could not remove leftover scheduler "${schedulerKey}": ${String(error)}`,
      )
    }
  }

  /**
   * A run is skipped while another run of the same job is active on any queue
   * of the module, so a job that changes queue never overlaps itself.
   */
  private async mayStart(
    queueName: string,
    job: Job,
    { overlap = "skip-cron-runs" }: JobRegistration,
  ) {
    if (overlap === "allow") return true
    if (overlap === "skip-cron-runs" && !job.repeatJobKey) return true

    const activeRunsPerQueue = await Promise.all(
      [...this.registry.getQueues()].map(async ([name, queue]) => {
        const activeJobs = (await queue.getActive()) as Job[]
        return activeJobs.filter(
          (activeJob) =>
            activeJob.name === job.name &&
            // Scheduler job ids repeat across queues, so only the run on this
            // queue with this id is the job itself.
            !(name === queueName && activeJob.id === job.id),
        )
      }),
    )

    return activeRunsPerQueue.every((activeRuns) => activeRuns.length === 0)
  }
}
