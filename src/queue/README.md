# Job Processing Module

Background job processing on BullMQ: job processors registered by decorator or at runtime, named queues with isolated workers, processes that only enqueue, cron scheduling, and optional OpenTelemetry-compatible telemetry.

## Dependencies

Requires the `SharedBullModule` (Redis-backed BullMQ connection) from `@lyrolab/nest-shared/bull`.

## Usage

1. Import the module:

```typescript
import { SharedBullModule } from "@lyrolab/nest-shared/bull"
import { SharedQueueModule } from "@lyrolab/nest-shared/queue"

@Module({
  imports: [SharedBullModule.forRoot(), SharedQueueModule.forRoot()],
})
export class AppModule {}
```

2. Create a job processor with the `@JobProcessor()` decorator:

```typescript
import { JobProcessor, JobProcessorInterface } from "@lyrolab/nest-shared/queue"

@Injectable()
@JobProcessor("my-job")
export class MyJobProcessor implements JobProcessorInterface {
  async process(job: Job) {
    // ...
  }
}
```

`process` also receives the worker's lock token, which BullMQ requires to move the active job, e.g. to postpone it without consuming an attempt:

```typescript
import { DelayedError, Job } from "bullmq"

async process(job: Job, token?: string) {
  if (await this.quota.isExhausted()) {
    await job.moveToDelayed(this.quota.resetsAt().getTime(), token)
    throw new DelayedError()
  }
  // ...
}
```

A thrown `DelayedError` is rethrown to BullMQ without being logged as a failure.

The value `process` resolves is dropped by default. With `returnValues: true`, it is passed to BullMQ, which stores it as the job's return value. BullMQ serialises it as JSON: a value it cannot serialise (a circular object, a `BigInt`) fails the job after the processor ran, so turn the option on only when every processor returns plain data or nothing.

3. Enqueue jobs — no queue argument, routing is resolved from the processor's registration:

```typescript
await this.queueService.add("my-job", { userId: 1 })

await this.queueService.addBulk([
  { name: "my-job", data: { userId: 1 } },
  { name: "my-job", data: { userId: 2 }, opts: { delay: 1000 } },
])
```

## Named queues

Each named queue gets its own BullMQ queue and its own worker with its own concurrency, isolating lanes from each other (e.g. a bulk `sync` backlog never delays `notifications`):

```typescript
SharedQueueModule.forRoot({
  queues: [
    { name: "sync", concurrency: 50 },
    { name: "notifications", concurrency: 10 },
  ],
})
```

Bind a processor to a named queue via the decorator's `queue` field:

```typescript
@JobProcessor({ name: "send_push", queue: "notifications" })
```

Rules:

- Omitting `queue` registers the job on the default queue; omitting the `queues` option entirely gives a single default queue.
- Job names are globally unique: the same job name on two different queues fails at startup.
- Referencing a queue name not declared in `queues` fails at startup.
- The default queue is named `default` unless `defaultQueueName` says otherwise. Its name is reserved: configure its worker with the module-level `concurrency` option.
- `queueService.getQueue(name)` returns the BullMQ queue for what the service does not cover (counts, lookups by job id, removals).

With `forRootAsync`, `queues`, `defaultQueueName`, `workers`, `defaultJobOptions` and `controller` stay static properties (queue, worker and route registration cannot wait for an async factory):

```typescript
SharedQueueModule.forRootAsync({
  queues: [{ name: "sync", concurrency: 50 }],
  useFactory: (config: ConfigService) => ({
    concurrency: config.get("QUEUE_CONCURRENCY"),
  }),
  inject: [ConfigService],
})
```

## Default job options

`defaultJobOptions` sets the options of every job added to a queue (retention, attempts, backoff). A queue's own value replaces the module-level one:

```typescript
SharedQueueModule.forRoot({
  defaultJobOptions: { removeOnComplete: { age: 3600, count: 1000 } },
  queues: [
    {
      name: "sync",
      defaultJobOptions: { attempts: 5, removeOnComplete: true },
    },
  ],
})
```

## Processes that only enqueue

A process that enqueues jobs without running them (an API server next to a worker deployment) sets `workers: false`. It declares the same queues and registers the same jobs, so routing is identical, but it starts no worker and never touches the cron schedulers:

```typescript
SharedQueueModule.forRoot({
  workers: process.env.RUN_WORKERS === "true",
  queues: [
    { name: "sync", concurrency: 50 },
    // A queue's own `worker` flag takes precedence over `workers`.
    { name: "notifications", worker: true },
  ],
})
```

## Registering jobs at runtime

A job whose processor is not a decorated provider (a job built from configuration, a handler owned by another service) is registered through the service:

```typescript
constructor(queueService: QueueService) {
  void queueService.register({
    name: "send_push",
    queue: "notifications",
    process: (job) => this.sendPush(job.data),
  })
}
```

`register` takes the same fields as the decorator. It throws when the queue is not declared or when the name is already registered on another queue; a name has one processor, the first one registered, so a job registered here before the application starts runs instead of a decorated processor of the same name on the same queue (the module logs a warning). Register before the application has started. A cron job registered later is scheduled at once, and the returned promise resolves when its scheduler is in sync.

## Unknown jobs and failures

- A job with a name the module does not know is completed without running. Set `failUnknownJobs: true` to fail it instead, which keeps it visible and retryable.
- A failed job is logged through the Nest `Logger` (error, stack and cause) and rethrown, so BullMQ honors attempts and backoff. The logs follow the application's logger: an application that turns the Nest logger off does not see them. Set `logJobFailures: false` when the processors already report their own failures.

## Cron jobs

```typescript
@JobProcessor({ name: "nightly-cleanup", cron: "0 0 * * *", queue: "sync" })
```

Schedulers are upserted on the job's queue by the process that runs its worker, once the application has started: every job is registered by then, and a release that fails to start leaves the schedulers as they were. A scheduler is replaced when its job's cron pattern changes, and a scheduler a job left on a previous queue is removed once the job has one on its new queue; schedulers with names the module does not know are left untouched.

`data` is the payload of the runs the schedule creates:

```typescript
@JobProcessor({ name: "nightly-cleanup", cron: "0 0 * * *", data: { scope: "all" } })
```

`overlap` decides whether a run may start while another run of the same job is active on any queue of the module. A skipped run completes without calling the processor.

| `overlap`                  | Runs created by the schedule | Runs enqueued through the service |
| -------------------------- | ---------------------------- | --------------------------------- |
| `skip-cron-runs` (default) | skipped                      | run                               |
| `skip-all-runs`            | skipped                      | skipped                           |
| `allow`                    | run                          | run                               |

Cron runs take `removeOnComplete` and `removeOnFail` from the queue's `defaultJobOptions`. Without them they are created with `removeOnComplete: { count: 100 }` and `removeOnFail: { age: 7 days, count: 1000 }`, so a frequent schedule does not grow Redis memory without bound. BullMQ applies these limits to the queue's whole completed and failed sets when a cron run finishes, so they also trim older non-cron jobs on the same queue.

## Moving a job to another queue

Change the `queue` field of the decorator and deploy; nothing else is needed, and old and new processes can run side by side during the rollout:

- New jobs are enqueued on the new queue.
- Jobs already waiting, delayed or retrying on the previous queue run there: a worker runs every job whose name the module knows, on whatever queue the job arrives.
- A cron job's scheduler is created on the new queue at startup, then removed from the previous one. The previous scheduler is removed only once the new one exists: a process that stops before it wrote the new scheduler, or that runs no worker for the new queue, leaves the previous one in place, so the job always has a schedule.
- If a run still arrives on the previous queue (a process on the previous release wrote the scheduler back), that run is processed, and the scheduler is removed again as soon as the new queue has one.

Keep the previous queue declared in `queues` until it is empty: a queue without a worker keeps its jobs but never runs them.

## Running a job outside a worker

`JobRunnerService.run(queueName, job, token?)` runs a job exactly as the module's workers do (routing, overlap, unknown jobs, failure logging). A process without workers can call it from its own BullMQ `Worker`, in a test for instance:

```typescript
const worker = new Worker(
  "sync",
  (job, token) => jobRunner.run("sync", job, token),
  connection,
)
```

## Telemetry

Pass any implementation of BullMQ's native `Telemetry` interface (e.g. [`bullmq-otel`](https://www.npmjs.com/package/bullmq-otel)); it is threaded into every queue and worker the module creates, giving distributed traces with producer→consumer context propagation:

```typescript
import { BullMQOtel } from "bullmq-otel"

SharedQueueModule.forRoot({
  telemetry: new BullMQOtel("my-api"),
})
```

Metrics (counters, histograms) are not emitted by this module — consumers derive them from queue events.

## HTTP surface

The module mounts no route by default. With `controller: true`, `POST /queue/add` (`{ name, data? }`) enqueues any job through the same name-based routing. The route has no guard of its own, so the application must protect it with a global guard: [`generateOpenApi()`](../openapi/README.md) fails on an application that does not.
