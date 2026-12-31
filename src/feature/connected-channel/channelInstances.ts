import { container } from '@/core/injection'
import { CurrentBehavior } from '@/feature/behavior/CurrentBehavior'
import { BehaviorLoader } from '@/feature/behavior/BehaviorLoader'
import { ConnectedChannel } from './ConnectedChannel'
import { CurrentChannel } from './CurrentChannel'

/**
 * What a call of a connected channel has to inject. The behavior is read once,
 * so a call ends with the version it started with. Throws a 409 if none is
 * published.
 *
 * @internal
 */
export async function channelInstances(channel: ConnectedChannel): Promise<[unknown, unknown][]> {
  const { behaviorId } = channel
  const instances: [unknown, unknown][] = [[CurrentChannel, CurrentChannel.of(channel)]]
  if (behaviorId) {
    const behavior = await container.resolve(BehaviorLoader).published(behaviorId)
    instances.push([CurrentBehavior, behavior])
  }
  return instances
}
