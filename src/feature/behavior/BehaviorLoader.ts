import { CustomError } from '@/core/error'
import { singleton } from '@/core/injection'
import { Logger } from '@/core/logger'
import { flattenValidationError, modelInfo, validateModel } from '@/core/validation'
import { Behavior } from './Behavior'
import { BehaviorMetadataStore, IBehaviorMetadata } from './BehaviorMetadataStore'
import { BehaviorRepository } from './BehaviorRepository'
import { BehaviorVersion } from './BehaviorVersion'
import { CurrentBehavior } from './CurrentBehavior'

const logger = new Logger('wabot:behavior')

/**
 * Reads the behavior that a call must have.
 *
 * @internal
 */
@singleton()
export class BehaviorLoader {
  constructor(
    private repository: BehaviorRepository,
    private metadata: BehaviorMetadataStore,
  ) {}

  /** The version that answers. Throws a 409 if there is none. */
  async published(id: string): Promise<CurrentBehavior<object>> {
    const behavior = await this.repository.find(id)
    if (behavior?.published) return this.open(behavior, behavior.published)
    throw new BehaviorNotPublishedError(id)
  }

  /** A version to try, published or not. */
  draft(behavior: Behavior, version: BehaviorVersion): CurrentBehavior<object> {
    return this.open(behavior, version, true)
  }

  private open(
    behavior: Behavior,
    { version, values, tools }: Pick<BehaviorVersion, 'version' | 'values' | 'tools'>,
    isTest = false,
  ): CurrentBehavior<object> {
    const { id, metadata } = behavior
    const given = { ...this.metadata.require(behavior.of) }
    return CurrentBehavior.of({
      id,
      version,
      values: this.valuesOf(given, values, `${id} (version ${version})`),
      tools,
      metadata,
      isTest,
    })
  }

  /** As the class of the app has them today, which may ask for more than when they were saved. */
  private valuesOf({ values: Values }: IBehaviorMetadata, stored: object, which: string): object {
    const info = modelInfo<object>(Values)
    const { value, error } = validateModel<object>(stored, info)
    if (!error) return value
    const issues = flattenValidationError(error).map(({ path }) => path)
    logger.warn(
      `The behavior ${which} does not have what ${Values.name} asks for now ` +
        `(${issues.join(', ')}): it goes on as it was saved`,
    )
    // The rest as always: a date is a `Date`, though another field is missing.
    const valid = Object.entries(info.properties).filter(([name]) => !(name in error.properties))
    const rest = validateModel<object>(stored, { ...info, properties: Object.fromEntries(valid) })
    return Object.assign(new Values(), stored, rest.value)
  }
}

/** A behavior has no version to answer with. */
export class BehaviorNotPublishedError extends CustomError {
  constructor(id: string) {
    super({
      httpCode: 409,
      code: 'BEHAVIOR_NOT_PUBLISHED',
      message: `The behavior ${id} has no published version`,
      humanMessage: 'It cannot answer yet: test a version and publish it',
    })
    this.name = 'BehaviorNotPublishedError'
  }
}
