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

@Injectable()
export class JobRegistryService {
  private readonly logger = new Logger(JobRegistryService.name)
  private readonly registrations = new Map<string, JobRegistration>()
  private readonly listeners: JobRegistrationListener[] = []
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
