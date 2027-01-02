import type { Request } from 'express'

/** What the pages need to be measured (`mountAnalytics` gives it). */
export interface IUiAnalytics {
  /** The address of the script. */
  script: string
  /** Whether it starts measuring by itself. */
  auto: boolean
  /** A page, by its path, sends to another one. */
  redirected(req: Request, path: string, location: string): Promise<void>
  /** An `@action` was answered: its name and the path of its controller. */
  action(name: string, path: string): Promise<void>
}
