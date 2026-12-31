import { createHash, randomUUID } from 'node:crypto'
import { Container, type DependencyContainer } from '@/core/injection'
import {
  Mindset,
  MindsetMetadataStore,
  MindsetOperator,
  mindsetToolClasses,
} from '@/feature/mindset'
import { type IToolSchema, ToolMetadataStore } from '@/feature/tool'
import { ToolSimulations } from '@/feature/tool/ToolSimulations'
import { CurrentCall } from '@/feature/voice-call/CurrentCall'
import type { IBehaviorMetadata } from './BehaviorMetadataStore'
import { CurrentBehavior } from './CurrentBehavior'

/** The `channelName` of the call that a mindset sees during its tests. */
export const behaviorTestChannelName = 'BehaviorTest'

/** A mindset with a behavior to try, in a container of its own where no real tool runs. */
export interface ITrial {
  bot: MindsetOperator
  simulations: ToolSimulations
  container: DependencyContainer
}

export async function openTrial(
  base: DependencyContainer,
  { mindset, tests }: IBehaviorMetadata,
  behavior: CurrentBehavior<object>,
  register: [any, any][] = [],
): Promise<ITrial> {
  const container = base.createChildContainer()
  const simulations = new ToolSimulations(tests.simulate)
  container.register(Container, { useValue: container })
  container.registerInstance(CurrentBehavior, behavior as CurrentBehavior)
  container.registerInstance(ToolSimulations, simulations)
  const metadata = await behavior.metadata()
  container.registerInstance(
    CurrentCall,
    CurrentCall.of({
      callId: randomUUID(),
      from: 'test',
      to: '',
      direction: 'inbound',
      channelName: behaviorTestChannelName,
      metadata,
    }),
  )
  for (const [token, instance] of register) container.registerInstance(token, instance)
  container.register(Mindset, { useClass: mindset })
  return { bot: container.resolve(MindsetOperator), simulations, container }
}

/**
 * What the tests say something about: the cases of the app, the model that
 * answers and the tools as it reads them. A pass is worth while it is the same.
 */
export async function signatureOf(
  { tests: { cases, turns } }: IBehaviorMetadata,
  bot: MindsetOperator,
): Promise<string> {
  const models = (await bot.resolveModels('realtime')).map(({ provider, model }) => [
    provider,
    model,
  ])
  const tools = (await bot.offeredTools()).map(asTheModelReadsIt)
  return createHash('sha256')
    .update(JSON.stringify([cases, turns, models, tools]))
    .digest('hex')
}

function asTheModelReadsIt({ name, description, parameters }: IToolSchema) {
  return [name, description, parameters]
}

/** The functions of the `@tools` classes of a mindset, with the class of each. */
export function functionsOf(
  { mindset }: IBehaviorMetadata,
  container: DependencyContainer,
): { owner: Function; name: string }[] {
  const { config } = container.resolve(MindsetMetadataStore).getMindsetInfo(mindset)
  const store = container.resolve(ToolMetadataStore)
  return [...mindsetToolClasses(config), ...(config?.optionalTools ?? [])].flatMap((owner) =>
    store.getToolClassInfo(owner).functions.map(({ name }) => ({ owner, name })),
  )
}
