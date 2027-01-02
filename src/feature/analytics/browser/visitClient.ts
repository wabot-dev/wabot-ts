// What islands use of the script that measures the visits (`visitScript.ts`).
// In a page that is not measured, and while the server renders, they do nothing.
import type { RememberLevel } from '../IAnalyticsConfig'

/** Of each page, what the server tells the script. */
export interface IVisitPageInfo {
  /** Its route, if the page is not public. */
  path?: string
  data?: Record<string, unknown>
  /** Whether it starts measuring by itself. */
  auto: boolean
}

interface IVisitApi {
  token?: string
  start(): void
  stop(): void
  remember(level: RememberLevel): Promise<void>
  page(info: IVisitPageInfo | null): void
}

function visitApi(): IVisitApi | undefined {
  return (globalThis as { __wabotVisit?: IVisitApi }).__wabotVisit
}

/**
 * Start measuring this page, where the analytics have `autoStart: false`. It
 * lasts until the browser loads another page, which has to call it again.
 */
export function startVisits(): void {
  visitApi()?.start()
}

/** Stop measuring this page, until the browser loads another one. */
export function stopVisits(): void {
  visitApi()?.stop()
}

/**
 * Change what this visitor is remembered by: `'none'`, `'visit'` or `{ days }`.
 * See `RememberLevel`. The browser keeps the choice.
 */
export async function rememberVisitor(level: RememberLevel): Promise<void> {
  await visitApi()?.remember(level)
}

/**
 * The header that says which visit a request belongs to, for the ones that a page
 * makes to the app itself. `callAction` already sends it.
 */
export function visitHeaders(): Record<string, string> {
  const token = visitApi()?.token
  return token ? { 'X-Wabot-Visit': token } : {}
}

/** @internal The navigation between pages without loading them tells where it is. */
export function visitArrived(info: IVisitPageInfo | null | undefined): void {
  visitApi()?.page(info ?? null)
}
