import { Inject, Injectable } from "@nestjs/common"
import { BulkJobOptions, Job, JobsOptions, Queue } from "bullmq"
import { JobDefinition } from "../models/job-definition"
import { QUEUE_MAP } from "../queue.constants"
import { JobRegistryService } from "./job-registry.service"

export type QueueBulkJob = {
  name: string
  data: any
  opts?: BulkJobOptions
}

@Injectable()
export class QueueService {
  constructor(
    private readonly registry: JobRegistryService,
    @Inject(QUEUE_MAP) private readonly queues: Map<string, Queue>,
  ) {}

  /**
   * Registers a job whose processor is not a provider decorated with
   * `@JobProcessor`. Register before the application has started; the promise
   * of a job registered later resolves once its cron schedule is in sync.
   */
  register(job: JobDefinition): Promise<void> {
    return this.registry.register(job)
  }

  /**
   * The BullMQ queue of that name, for what this service does not cover
   * (counts, lookups by job id, removals).
   */
  getQueue(queueName: string): Queue {
    const queue = this.queues.get(queueName)
    if (!queue) {
      throw new Error(
        `Unknown queue "${queueName}". Declare it in the module's "queues" option.`,
      )
    }
    return queue
  }

  add(
    name: string,
    data: any,
    opts?: JobsOptions,
  ): Promise<Job<any, any, string>> {
    return this.queueFor(this.registry.resolveQueueName(name)).add(
      name,
      data,
      opts,
    )
  }

  async addBulk(jobs: QueueBulkJob[]): Promise<Job<any, any, string>[]> {
    const jobsByQueue = new Map<string, QueueBulkJob[]>()
    for (const job of jobs) {
      const queueName = this.registry.resolveQueueName(job.name)
      const group = jobsByQueue.get(queueName) ?? []
      group.push(job)
      jobsByQueue.set(queueName, group)
    }

    const results = await Promise.all(
      [...jobsByQueue.entries()].map(([queueName, group]) =>
        this.queueFor(queueName).addBulk(group),
      ),
    )

    return results.flat()
  }

  private queueFor(queueName: string): Queue {
    return this.queues.get(queueName)!
  }
}
