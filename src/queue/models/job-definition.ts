import { JobProcessorMetadata } from "../decorators/queue.decorator"
import { JobProcessorInterface } from "./job-processor-interface"

/**
 * A job registered at runtime with `QueueService.register`, for a processor
 * that is not a decorated provider.
 */
export type JobDefinition = JobProcessorMetadata & JobProcessorInterface
