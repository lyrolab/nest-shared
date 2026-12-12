import { Job } from "bullmq"

export type JobProcessorInterface = {
  /**
   * The resolved value is dropped unless the module's `returnValues` option
   * is set, in which case BullMQ stores it as the job's return value.
   */
  process: (job: Job, token?: string) => Promise<unknown>
}
