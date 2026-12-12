import { BullModule, getQueueToken } from "@nestjs/bullmq"
import { DynamicModule, Module, Provider } from "@nestjs/common"
import { DiscoveryModule } from "@nestjs/core"
import { Queue } from "bullmq"
import { QueueController } from "./controllers/queue.controller"
import {
  QueueDefinition,
  QueueModuleAsyncOptions,
  QueueModuleFactoryOptions,
  QueueModuleOptions,
  QueueModuleStaticOptions,
  QueueOptionsFactory,
} from "./interfaces/queue-options.interface"
import { createQueueProcessor } from "./processors/queue-processor.factory"
import {
  DEFAULT_QUEUE,
  QUEUE_DEFAULT_NAME,
  QUEUE_MAP,
  QUEUE_MODULE_OPTIONS,
} from "./queue.constants"
import { JobRegistryService } from "./services/job-registry.service"
import { JobRunnerService } from "./services/job-runner.service"
import { QueueService } from "./services/queue.service"

type RegisteredQueue = Pick<QueueDefinition, "name" | "defaultJobOptions">

type ModuleConfig = {
  registerQueues: (queues: RegisteredQueue[]) => DynamicModule
  optionsProviders: Provider[]
  imports?: DynamicModule["imports"]
  exports: NonNullable<DynamicModule["exports"]>
}

@Module({})
export class SharedQueueModule {
  static forRoot(options: QueueModuleOptions = {}): DynamicModule {
    return this.buildModule(options, {
      registerQueues: (queues) =>
        BullModule.registerQueue(
          ...queues.map(({ name, defaultJobOptions }) => ({
            name,
            telemetry: options.telemetry,
            ...(defaultJobOptions && { defaultJobOptions }),
          })),
        ),
      optionsProviders: [{ provide: QUEUE_MODULE_OPTIONS, useValue: options }],
      exports: [QueueService],
    })
  }

  static forRootAsync(options: QueueModuleAsyncOptions): DynamicModule {
    return this.buildModule(options, {
      registerQueues: (queues) =>
        BullModule.registerQueueAsync(
          ...queues.map(({ name, defaultJobOptions }) => ({
            name,
            useFactory: (moduleOptions?: QueueModuleFactoryOptions) => ({
              telemetry: moduleOptions?.telemetry,
              ...(defaultJobOptions && { defaultJobOptions }),
            }),
            inject: [QUEUE_MODULE_OPTIONS],
          })),
        ),
      optionsProviders: this.createAsyncProviders(options),
      imports: options.imports,
      // QUEUE_MODULE_OPTIONS is exported so the registerQueueAsync factories
      // (child modules of BullModule) can inject it from the global scope.
      exports: [QueueService, QUEUE_MODULE_OPTIONS],
    })
  }

  private static buildModule(
    options: QueueModuleStaticOptions,
    config: ModuleConfig,
  ): DynamicModule {
    const defaultQueueName = options.defaultQueueName ?? DEFAULT_QUEUE
    const allDefinitions: QueueDefinition[] = [
      { name: defaultQueueName },
      ...this.validateQueueDefinitions(options.queues, defaultQueueName),
    ]
    const queueNames = allDefinitions.map((definition) => definition.name)
    const workerDefinitions = allDefinitions.filter(
      (definition) => definition.worker ?? options.workers ?? true,
    )

    return {
      module: SharedQueueModule,
      global: true,
      imports: [
        config.registerQueues(
          allDefinitions.map(({ name, defaultJobOptions }) => ({
            name,
            defaultJobOptions: defaultJobOptions ?? options.defaultJobOptions,
          })),
        ),
        DiscoveryModule,
        ...(config.imports ?? []),
      ],
      providers: [
        ...config.optionsProviders,
        { provide: QUEUE_DEFAULT_NAME, useValue: defaultQueueName },
        {
          provide: QUEUE_MAP,
          useFactory: (...queues: Queue[]) =>
            new Map(queueNames.map((name, i) => [name, queues[i]])),
          inject: queueNames.map((name) => getQueueToken(name)),
        },
        JobRegistryService,
        JobRunnerService,
        QueueService,
        ...workerDefinitions.map((definition) =>
          createQueueProcessor(
            definition,
            definition.name === defaultQueueName,
          ),
        ),
      ],
      exports: [...config.exports, JobRunnerService],
      controllers: options.controller === false ? [] : [QueueController],
    }
  }

  private static validateQueueDefinitions(
    queues: QueueDefinition[] = [],
    defaultQueueName: string,
  ): QueueDefinition[] {
    const seen = new Set<string>()
    for (const { name } of queues) {
      if (name === defaultQueueName) {
        throw new Error(
          `Queue name "${defaultQueueName}" is reserved for the default queue. Use the module-level options instead.`,
        )
      }
      if (seen.has(name)) {
        throw new Error(`Duplicate queue definition: ${name}`)
      }
      seen.add(name)
    }
    return queues
  }

  private static createAsyncProviders(
    options: QueueModuleAsyncOptions,
  ): Provider[] {
    if (options.useExisting || options.useFactory) {
      return [this.createAsyncOptionsProvider(options)]
    }

    return [
      this.createAsyncOptionsProvider(options),
      {
        provide: options.useClass!,
        useClass: options.useClass!,
      },
    ]
  }

  private static createAsyncOptionsProvider(
    options: QueueModuleAsyncOptions,
  ): Provider {
    if (options.useFactory) {
      return {
        provide: QUEUE_MODULE_OPTIONS,
        useFactory: options.useFactory,
        inject: options.inject || [],
      }
    }

    return {
      provide: QUEUE_MODULE_OPTIONS,
      useFactory: async (optionsFactory: QueueOptionsFactory) => {
        return optionsFactory.createQueueOptions()
      },
      inject: [options.useExisting || options.useClass!],
    }
  }
}
