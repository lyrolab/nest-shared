import { InjectQueue, Processor } from "@nestjs/bullmq"
import { Inject, Injectable, Optional, SetMetadata, Type } from "@nestjs/common"
import { Queue } from "bullmq"
import {
  QueueDefinition,
  QueueModuleOptions,
} from "../interfaces/queue-options.interface"
import {
  DEFAULT_QUEUE,
  QUEUE_MODULE_OPTIONS,
  WORKER_METADATA_KEY,
} from "../queue.constants"
import { JobRegistryService } from "../services/job-registry.service"
import { JobRunnerService } from "../services/job-runner.service"
import { BaseQueueProcessor } from "./base-queue.processor"

export function createQueueProcessor(
  queueDefinition: QueueDefinition,
  isDefaultQueue = queueDefinition.name === DEFAULT_QUEUE,
): Type<BaseQueueProcessor> {
  @Injectable()
  @Processor(queueDefinition.name)
  class NamedQueueProcessor extends BaseQueueProcessor {
    protected readonly queueName = queueDefinition.name

    constructor(
      registry: JobRegistryService,
      @InjectQueue(queueDefinition.name) queue: Queue,
      runner: JobRunnerService,
      @Optional()
      @Inject(QUEUE_MODULE_OPTIONS)
      options?: QueueModuleOptions,
    ) {
      super(registry, queue, runner)

      // The default queue's concurrency comes from the module-level option;
      // telemetry may only be known at DI time (forRootAsync), hence
      // constructor-time metadata instead of decorator worker options.
      const concurrency =
        queueDefinition.concurrency ??
        (isDefaultQueue ? options?.concurrency : undefined)
      const telemetry = options?.telemetry

      // A concurrency BullMQ rejects, such as 0, is passed on so that the
      // worker refuses to start instead of running with BullMQ's default.
      if (concurrency !== undefined || telemetry) {
        SetMetadata(WORKER_METADATA_KEY, {
          ...(concurrency !== undefined && { concurrency }),
          ...(telemetry && { telemetry }),
        })(NamedQueueProcessor)
      }
    }
  }

  Object.defineProperty(NamedQueueProcessor, "name", {
    value: `QueueProcessor_${queueDefinition.name}`,
  })

  return NamedQueueProcessor
}
