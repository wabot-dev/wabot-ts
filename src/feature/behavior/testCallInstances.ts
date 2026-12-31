import { container } from '@/core/injection'
import { ToolSimulations } from '@/feature/tool/ToolSimulations'
import { BehaviorLoader } from './BehaviorLoader'
import { BehaviorMetadataStore } from './BehaviorMetadataStore'
import { BehaviorRepository, BehaviorVersionRepository } from './BehaviorRepository'
import { BehaviorVersion } from './BehaviorVersion'
import { CurrentBehavior } from './CurrentBehavior'

/**
 * What a call has to inject for somebody to talk to a version without publishing
 * it: that version, and its simulated tools instead of the real ones.
 *
 * @internal
 */
export async function testCallInstances({
  id,
  version,
}: {
  id: string
  version: number
}): Promise<[unknown, unknown][]> {
  const versions = container.resolve(BehaviorVersionRepository)
  const [behavior, draft] = await Promise.all([
    container.resolve(BehaviorRepository).findOrThrow(id),
    versions.findOneByBehaviorIdAndVersion(id, version) as Promise<BehaviorVersion>,
  ])
  const { tests } = container.resolve(BehaviorMetadataStore).require(behavior.of)
  return [
    [CurrentBehavior, container.resolve(BehaviorLoader).draft(behavior, draft)],
    [ToolSimulations, new ToolSimulations(tests.simulate)],
  ]
}
