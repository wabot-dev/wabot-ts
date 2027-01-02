import { CustomError } from '@/core/error'
import { Container, DependencyContainer } from '@/core/injection'
import { Logger } from '@/core/logger'
import { validateAndTransform } from '@/core/validation'
import { EXPRESS_REQ, EXPRESS_RES } from '@/feature/rest-controller/injection-tokens'
import type { Request, Response } from 'express'
import { IAnalyticsMetadata } from './AnalyticsMetadataStore'
import { cleanData } from './cleanText'

const logger = new Logger('wabot:analytics')

/** Who it is, for the app. */
export interface IVisitorData {
  own?: Record<string, unknown>
  userId?: string
}

/** What the `visitorData()` of the app says in this container. Never throws. */
export async function visitorDataIn(
  { constructor, config: { visitorData } }: IAnalyticsMetadata,
  container: DependencyContainer,
): Promise<IVisitorData> {
  if (!visitorData) return {}
  try {
    const given = await container.resolve(constructor).visitorData!()
    const { value, error } = validateAndTransform((given ?? {}) as any, visitorData)
    if (error) {
      const wrong = Object.keys(error.properties ?? {}).join(', ')
      logger.error(`visitorData() gave something not valid (${wrong}), so it is not stored`)
      return {}
    }
    const own = cleanData({ ...(value as Record<string, unknown>) })
    if (!own || Object.keys(own).length === 0) return {}
    const userId = own.userId == null ? undefined : String(own.userId)
    return { own, userId }
  } catch (error) {
    logger.error('visitorData() failed, so what happened is stored without it', error)
    return {}
  }
}

/** The same for a request with no handler: running first the `middlewares` of the analytics. */
export async function visitorDataOf(
  metadata: IAnalyticsMetadata,
  req: Request,
  res: Response,
  baseContainer: DependencyContainer,
): Promise<IVisitorData> {
  if (!metadata.config.visitorData) return {}
  const container = baseContainer.createChildContainer()
  const answer = withoutAnswering(res)
  container.register(Container, { useValue: container })
  container.register(EXPRESS_REQ, { useValue: req })
  container.register(EXPRESS_RES, { useValue: answer })
  try {
    for (const middleware of metadata.config.middlewares ?? []) {
      await container.resolve(middleware).handle(req, answer, container)
      if (answer.headersSent) return {}
    }
    return await visitorDataIn(metadata, container)
  } catch (error) {
    // That nobody signed in is what a middleware is there to say.
    if (!(error instanceof CustomError)) logger.error('a middleware of the analytics failed', error)
    return {}
  } finally {
    await container.dispose()
  }
}

/**
 * The response, for a middleware that may set a cookie (a session that renews
 * itself) but must not answer: sending a visitor to sign in is for the pages.
 */
function withoutAnswering(res: Response): Response {
  let answered = false
  const answer = () => {
    answered = true
    return proxy
  }
  const own: Record<string | symbol, unknown> = {
    status: () => proxy,
    sendStatus: answer,
    redirect: answer,
    render: answer,
    send: answer,
    json: answer,
    end: answer,
    write: () => true,
    writeHead: () => proxy,
  }
  const proxy: Response = new Proxy(res, {
    get(target, name) {
      if (name === 'headersSent') return answered || target.headersSent
      if (name in own) return own[name]
      const value = Reflect.get(target, name, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  return proxy
}
