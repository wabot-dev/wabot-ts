import { container } from '@/core/injection'
import { Logger } from '@/core/logger'
import { modelInfo } from '@/core/validation'
import { ToolCatalog } from '@/feature/agent'
import { ChatBotMetadataStore } from '@/feature/chat-bot'
import { BehaviorMetadataStore } from './BehaviorMetadataStore'
import { BehaviorTester, notSimulated } from './BehaviorTester'
import { expectedCalls } from './behaviorTests'
import { CurrentBehavior } from './CurrentBehavior'
import { openTrial } from './openTrial'

const logger = new Logger('wabot:behavior')

/**
 * Find what is wrong in the `behavior` of the mindsets before a user does.
 * Returns how to stop the tests that are running, or `null` if no mindset has
 * one. `run()` calls it.
 */
export async function checkBehaviors(): Promise<(() => Promise<void>) | null> {
  const behaviors = container.resolve(BehaviorMetadataStore).getAll()
  if (behaviors.length === 0) return null

  const names = new Set<string>()
  const catalog = container.resolve(ToolCatalog)
  const chats = container.resolve(ChatBotMetadataStore).getChatBotsMetadata()
  for (const metadata of behaviors) {
    const { name, mindset, values, tests } = metadata
    if (names.has(name)) throw new Error(`Two mindsets have a behavior called '${name}'`)
    names.add(name)
    if (Object.keys(modelInfo(values).properties).length === 0) {
      throw new Error(`${values.name}, the values of the behavior '${name}', has no validators`)
    }
    if (chats.some(({ mindsetConstructor }) => mindsetConstructor === mindset)) {
      throw new Error(`${mindset.name} has a behavior, which is for calls: @chatBot cannot use it`)
    }

    const { bot } = await openTrial(container, metadata, CurrentBehavior.of({ values: {} }))
    const known = new Set(bot.tools().map((tool) => tool.name))
    for (const kase of tests.cases) {
      const named = [...expectedCalls(kase).map(({ tool }) => tool), ...(kase.neverCalls ?? [])]
      const unknown = named.find((tool) => !known.has(tool))
      if (unknown === undefined) continue
      throw new Error(`The case '${kase.name}' names '${unknown}', which ${mindset.name} has not`)
    }
    // Not from the mindset: its describe() may not work without values.
    const optional = new Set(catalog.options(mindset).map((tool) => tool.name))
    if (tests.cases.every((kase) => expectedCalls(kase).some(({ tool }) => optional.has(tool)))) {
      logger.warn(
        `Every case of '${name}' expects an optional tool, so all of them are skipped when those ` +
          'are off, and such a version cannot be published: add a case without them to behaviorTests',
      )
    }
    const missing = notSimulated(metadata, container)
    if (missing.length === 0) continue
    const tools = missing.map(({ owner, name }) => `${owner.name}.${name}`).join(', ')
    logger.warn(
      `No version of '${name}' with these tools can pass its tests until something answers for ` +
        `them, in the simulate of behaviorTests: ${tools}`,
    )
  }
  return () => container.resolve(BehaviorTester).stop()
}
