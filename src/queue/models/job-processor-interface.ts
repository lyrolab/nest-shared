import { Job } from "bullmq"

export type JobProcessorInterface = {
  /**
   * The resolved value is stored by BullMQ as the job's return value.
   */
  process: (job: Job, token?: string) => Promise<unknown>
}
