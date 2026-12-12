import { Inject, Injectable, Logger, Optional } from "@nestjs/common"
import { DiscoveryService } from "@nestjs/core"
import { Queue } from "bullmq"
import {
  JobOverlap,
  JobProcessor,
  JobProcessorMetadata,
} from "../decorators/queue.decorator"
import { JobDefinition } from "../models/job-definition"
import { JobProcessorInterface } from "../models/job-processor-interface"
import {
  DEFAULT_QUEUE,
  QUEUE_DEFAULT_NAME,
  QUEUE_MAP,
} from "../queue.constants"

export type JobRegistration = {
  name: string
  cron?: string
  queue: string
  data?: unknown
  overlap?: JobOverlap
  instance: JobProcessorInterface | null
}

export type JobRegistrationListener = (job: JobRegistration) => Promise<void>

export type JobScheduledListener = (name: string) => Promise<void>

@Injectable()
export class JobRegistryService {
  private readonly logger = new Logger(JobRegistryService.name)
  private readonly registrations = new Map<string, JobRegistration>()
  private readonly listeners: JobRegistrationListener[] = []
  private readonly scheduled = new Set<string>()
  private readonly scheduledListeners: JobScheduledListener[] = []
  private discovered = false

  constructor(
    private readonly discoveryService: DiscoveryService,
    @Inject(QUEUE_MAP) private readonly queues: Map<string, Queue>,
    @Optional()
    @Inject(QUEUE_DEFAULT_NAME)
    private readonly defaultQueueName: string = DEFAULT_QUEUE,
  ) {}

  getJobs(): JobRegistration[] {
    return [...this.load().values()]
  }

  getJob(name: string): JobRegistration | undefined {
    return this.load().get(name)
  }

  getQueues(): ReadonlyMap<string, Queue> {
    return this.queues
  }

  resolveQueueName(name: string): string {
    return this.load().get(name)?.queue ?? this.defaultQueueName
  }

  /**
   * Registers a job whose processor is not a decorated provider. An invalid
   * registration throws. The promise resolves once the job's cron schedule is
   * in sync, which only takes time for a job registered after the application
   * has started.
   */
  register({ process, ...metadata }: JobDefinition): Promise<void> {
    const registration = this.toRegistration(metadata, { process })
    if (!this.add(registration)) return Promise.resolve()

    return Promise.all(
      this.listeners.map((listener) => listener(registration)),
    ).then(() => undefined)
  }

  /**
   * Calls the listener for every job registered from now on.
   */
  onRegister(listener: JobRegistrationListener) {
    this.listeners.push(listener)
  }

  /**
   * Records that this process wrote the job's scheduler on the job's own
   * queue, then waits for the listeners.
   */
  async markScheduled(name: string) {
    this.scheduled.add(name)
    await Promise.all(this.scheduledListeners.map((listener) => listener(name)))
  }

  /**
   * Calls the listener for every job scheduled on its own queue from now on.
   */
  onScheduled(listener: JobScheduledListener) {
    this.scheduledListeners.push(listener)
  }

  /**
   * Whether a scheduler the job left on another queue can go: the job's own
   * queue has one, or the job is no longer a cron job. Removing it any sooner
   * would leave the job without a schedule if this process stopped before it
   * wrote the new one.
   *
   * @param keysOf lists the scheduler keys of a queue; pass a cached lookup to
   * check many jobs
   */
  async isScheduledOnItsQueue(
    { name, cron, queue }: JobRegistration,
    keysOf = (queueName: string) => this.schedulerKeys(queueName),
  ): Promise<boolean> {
    if (!cron || this.scheduled.has(name)) return true

    const keys = await keysOf(queue)
    // The job may have been scheduled while Redis was being read.
    return keys.has(name) || this.scheduled.has(name)
  }

  /**
   * The keys of the schedulers a queue holds in Redis. A job's scheduler has
   * the job's name as its key.
   */
  async schedulerKeys(queueName: string): Promise<Set<string>> {
    const schedulers =
      (await this.queues.get(queueName)?.getJobSchedulers()) ?? []

    return new Set(
      schedulers.flatMap((scheduler) =>
        scheduler?.key ? [scheduler.key] : [],
      ),
    )
  }

  private load(): Map<string, JobRegistration> {
    if (this.discovered) return this.registrations

    for (const provider of this.discoveryService.getProviders({
      metadataKey: JobProcessor.KEY,
    })) {
      const metadata = this.discoveryService.getMetadataByDecorator(
        JobProcessor,
        provider,
      )
      if (!metadata) continue

      const registration = this.toRegistration(
        typeof metadata === "string" ? { name: metadata } : metadata,
        (provider.instance as JobProcessorInterface) ?? null,
      )
      const added = this.add(registration)
      const kept = this.registrations.get(registration.name)
      if (!added && kept?.instance !== registration.instance) {
        this.logger.warn(
          `Job "${registration.name}" has more than one processor on queue "${registration.queue}": the first one registered runs, the others are ignored`,
        )
      }
    }

    this.discovered = true
    return this.registrations
  }

  private toRegistration(
    { name, cron, queue, data, overlap }: JobProcessorMetadata,
    instance: JobProcessorInterface | null,
  ): JobRegistration {
    return {
      name,
      cron,
      queue: queue ?? this.defaultQueueName,
      data,
      overlap,
      instance,
    }
  }

  /**
   * Adds a registration unless its name is already taken on the same queue.
   */
  private add(registration: JobRegistration): boolean {
    const { name, queue } = registration

    if (!this.queues.has(queue)) {
      throw new Error(
        `Job "${name}" is registered on unknown queue "${queue}". Declare it in the module's "queues" option.`,
      )
    }

    const existing = this.registrations.get(name)
    if (existing) {
      if (existing.queue !== queue) {
        throw new Error(
          `Job name "${name}" is registered on multiple queues ("${existing.queue}", "${queue}"). Job names must be globally unique.`,
        )
      }
      return false
    }

    this.registrations.set(name, registration)
    return true
  }
}
