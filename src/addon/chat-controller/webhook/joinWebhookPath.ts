import type { Express } from 'express'
import { container } from '@/core/injection'
import { ExpressProvider } from '@/feature/express'

const pathsByApp = new WeakMap<Express, Map<string, Set<unknown>>>()

/**
 * Add a receiver to a webhook path that several channels may share (several
 * WhatsApp numbers with one URL). Express never takes a route back, so the path
 * is mounted once, by the first receiver, and `mount` gets the live set of
 * receivers to look at on each request.
 *
 * Returns the function that takes the receiver out of the path.
 */
export function joinWebhookPath<T>(
  kind: string,
  path: string,
  receiver: T,
  mount: (receivers: ReadonlySet<T>) => void,
): () => void {
  const app = container.resolve(ExpressProvider).getExpress()
  let paths = pathsByApp.get(app)
  if (!paths) pathsByApp.set(app, (paths = new Map()))

  const key = `${kind} ${path}`
  const joined = paths.get(key) as Set<T> | undefined
  const receivers = joined ?? new Set<T>()
  receivers.add(receiver)
  if (!joined) {
    paths.set(key, receivers)
    mount(receivers)
  }
  return () => {
    receivers.delete(receiver)
  }
}
