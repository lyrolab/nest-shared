import { ModuleMetadata, Type } from "@nestjs/common"
import { DefaultJobOptions, Telemetry } from "bullmq"

export interface QueueDefinition {
  name: string
  concurrency?: number

  /**
   * Whether this process runs a worker for the queue. Defaults to the
   * module-level `workers` option.
   */
  worker?: boolean

  /**
   * Default options of the jobs added to the queue (retention, attempts,
   * backoff). Defaults to the module-level `defaultJobOptions` option.
   */
  defaultJobOptions?: DefaultJobOptions
}

/**
 * Options that decide which queues, workers and routes exist. They are read
 * when the module is defined, so an async factory cannot provide them.
 */
export interface QueueModuleStaticOptions {
  /**
   * Additional named queues, each with its own worker and concurrency.
   */
  queues?: QueueDefinition[]

  /**
   * Name of the default queue, which runs the jobs that declare no queue.
   * Defaults to "default".
   */
  defaultQueueName?: string

  /**
   * Whether this process runs workers. Set it to false in a process that only
   * enqueues jobs. A queue's own `worker` option takes precedence. Defaults to
   * true.
   */
  workers?: boolean

  /**
   * Default options of the jobs added to every queue.
   */
  defaultJobOptions?: DefaultJobOptions

  /**
   * Whether to mount `POST /queue/add`. It exposes adding any job over HTTP and
   * has no guard of its own, so the application must protect it. Defaults to
   * false.
   */
  controller?: boolean
}

export interface QueueModuleOptions extends QueueModuleStaticOptions {
  /**
   * Worker concurrency for the default queue.
   */
  concurrency?: number

  /**
   * BullMQ-native telemetry (e.g. BullMQOtel), threaded into every queue and
   * worker the module creates.
   */
  telemetry?: Telemetry

  /**
   * Whether a job with a name the module does not know fails instead of being
   * completed without running. Defaults to false.
   */
  failUnknownJobs?: boolean

  /**
   * Whether the value a processor resolves is passed to BullMQ, which stores
   * it as the job's return value. BullMQ serialises it as JSON, and a value it
   * cannot serialise (a circular object, a BigInt) fails the job after the
   * processor ran. Defaults to false: a job completes with no return value.
   */
  returnValues?: boolean

  /**
   * Whether the module logs the error of a failed job. Set it to false when
   * the processors already report their own failures. Defaults to true.
   */
  logJobFailures?: boolean
}

/**
 * Options resolvable through an async factory. The static options are
 * excluded: BullMQ queue and worker registration happens at module-definition
 * time, so they are properties of `QueueModuleAsyncOptions` instead.
 */
export type QueueModuleFactoryOptions = Omit<
  QueueModuleOptions,
  keyof QueueModuleStaticOptions
>

export interface QueueModuleAsyncOptions
  extends Pick<ModuleMetadata, "imports">, QueueModuleStaticOptions {
  useFactory?: (
    ...args: any[]
  ) => Promise<QueueModuleFactoryOptions> | QueueModuleFactoryOptions
  inject?: any[]
  useClass?: Type<QueueOptionsFactory>
  useExisting?: Type<QueueOptionsFactory>
}

export interface QueueOptionsFactory {
  createQueueOptions():
    | Promise<QueueModuleFactoryOptions>
    | QueueModuleFactoryOptions
}
