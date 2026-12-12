import { DiscoveryService } from "@nestjs/core"

/**
 * Whether a run may start while another run of the same job is active on any
 * queue of the module. A skipped run completes without calling the processor.
 * - `skip-cron-runs` (default): runs created by the cron schedule are skipped,
 *   runs enqueued through the queue service are not.
 * - `skip-all-runs`: every run is skipped, whatever enqueued it.
 * - `allow`: no run is skipped; the processor arbitrates.
 */
export type JobOverlap = "skip-cron-runs" | "skip-all-runs" | "allow"

export type JobProcessorMetadata = {
  /**
   * The name of the job.
   */
  name: string

  /**
   * If the job should be processed on a schedule, configure the cron expression.
   * @example "0 0 * * *"
   */
  cron?: string

  /**
   * The named queue this job runs on. Omitted means the default queue.
   */
  queue?: string

  /**
   * The payload of the runs created by the cron schedule. Omitted means none.
   */
  data?: unknown

  /**
   * Whether a run may start while another run of the job is active.
   */
  overlap?: JobOverlap
}

export const JobProcessor = DiscoveryService.createDecorator<
  string | JobProcessorMetadata
>()
