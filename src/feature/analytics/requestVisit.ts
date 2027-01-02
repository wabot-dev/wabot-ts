import { AsyncLocalStorage } from 'node:async_hooks'
import type { Request, Response } from 'express'

import { clearOnDetach } from '@/core/async-scope'
import type { DependencyContainer } from '@/core/injection'

/** The id of the visit, as the pages send it: `callAction` and any request to the app. */
export const VISIT_HEADER = 'X-Wabot-Visit'
/** The same in a plain `<form>`. Nobody else sees it: it is taken out of the body. */
export const VISIT_FIELD = '_wabot_visit'

export interface IVisitRequest {
  req: Request
  res: Response
  /** The address and the name of the browser. Taken at the start: a closed connection has none. */
  looks: string
  /** What the page said of its visit. */
  token?: string
  /** The one of the handler, where its middlewares left who signed in. */
  container?: DependencyContainer
}

const storage = new AsyncLocalStorage<IVisitRequest | undefined>()
clearOnDetach((fn) => storage.run(undefined, fn))

/** So whatever runs for a request, however deep, can tell whose visit it is. */
export function runWithVisitRequest<T>(req: Request, res: Response, fn: () => T): T {
  return storage.run({ req, res, looks: looksOf(req), token: req.get(VISIT_HEADER) }, fn)
}

export function looksOf(req: Request): string {
  return `${req.ip ?? ''}\n${req.get('user-agent') ?? ''}`
}

export function currentVisitRequest(): IVisitRequest | undefined {
  return storage.getStore()
}

/** What a handler is about to run with. Takes the field of the visit out of the body. */
export function enterHandler(req: Request, container: DependencyContainer): void {
  const field: unknown = req.body?.[VISIT_FIELD]
  if (field !== undefined) delete req.body[VISIT_FIELD]
  const current = storage.getStore()
  if (!current) return
  current.container = container
  if (typeof field === 'string') current.token ??= field
}
