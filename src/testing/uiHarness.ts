import { Server } from 'node:http'

import { IConstructor } from '@/core/generics'
import { container, Container, DependencyContainer } from '@/core/injection'
import { AnalyticsMetadataStore, mountAnalytics } from '@/feature/analytics'
import { ExpressProvider } from '@/feature/express'
import { HttpServerProvider } from '@/feature/http'
import { registerUiControllers, UiRendererRegistry } from '@/feature/ui-controller'
import { PreactRenderer } from '@/addon/ui/preact'
import { PAGE_INFO_ID, VISIT_ROUTE } from '@/feature/analytics/browser/visitScript'
import { registerTestDefaults } from './testDefaults'

export interface IUiHarnessOptions {
  controllers: IConstructor<any>[]
  /** Extra DI registrations visible to middlewares and controllers: [token, instance]. */
  register?: [any, any][]
  /** The class with `@analytics`, to test what it measures with `visit()`. Needs `useMemoryRepositories()`. */
  analytics?: IConstructor<any>
}

export interface IUiVisitOptions {
  /** The page that had the link: another site, or one of this same one. */
  referrer?: string
  /** Of whoever visits: a session cookie, another `User-Agent`. */
  headers?: Record<string, string>
}

/** A page that somebody has open. */
export interface IUiVisit {
  page: IUiResponse
  /** What its browser sends with the next requests: `ui.action(path, body, { headers: visit.headers })`. */
  headers: Record<string, string>
}

const A_BROWSER =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36'

export interface IUiRequestOptions {
  body?: unknown
  headers?: Record<string, string>
  query?: Record<string, string>
  /** Follow redirects ("follow", default) or capture them ("manual"). */
  redirect?: 'follow' | 'manual'
}

export interface IUiResponse {
  status: number
  /** Raw response body. */
  text: string
  headers: Headers
  /** Parse the body as JSON (for @action responses). */
  json(): any
}

/**
 * Mounts @uiController classes on a private HTTP server (ephemeral port) and
 * exercises the real pipeline: middlewares/guards, validation, SSR and actions.
 * Islands render as static SSR HTML (no client bundling needed for tests).
 */
export class UiHarness {
  readonly container: DependencyContainer

  private server: Server
  private baseUrl = ''

  private constructor(options: IUiHarnessOptions) {
    const child = container.createChildContainer()
    child.register(Container, { useValue: child })
    registerTestDefaults(child)

    for (const [token, instance] of options.register ?? []) {
      child.registerInstance(token, instance)
    }

    const rendererRegistry = child.resolve(UiRendererRegistry)
    if (!rendererRegistry.hasDefault()) {
      rendererRegistry.setDefault(new PreactRenderer())
    }

    this.container = child

    const httpServerProvider = new HttpServerProvider()
    const expressProvider = new ExpressProvider(httpServerProvider)
    if (options.analytics) child.resolve(AnalyticsMetadataStore).choose(options.analytics)
    registerUiControllers(options.controllers, {
      baseContainer: child,
      expressProvider,
      analytics: options.analytics && mountAnalytics(expressProvider.getExpress(), child),
    })
    this.server = httpServerProvider.getHttpServer()
  }

  static async create(options: IUiHarnessOptions): Promise<UiHarness> {
    const harness = new UiHarness(options)
    await harness.listen()
    return harness
  }

  private listen(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject)
      this.server.listen(0, '127.0.0.1', () => {
        const address = this.server.address()
        if (!address || typeof address === 'string') {
          reject(new Error('UiHarness: could not determine server port'))
          return
        }
        this.baseUrl = `http://127.0.0.1:${address.port}`
        resolve()
      })
    })
  }

  get url(): string {
    return this.baseUrl
  }

  /** GET a view; returns the rendered HTML document. */
  get(path: string, options: IUiRequestOptions = {}): Promise<IUiResponse> {
    return this.request('GET', path, options)
  }

  /** POST to an @action route (e.g. "/my/ui/_action/addTodo"). */
  action(path: string, body?: unknown, options: IUiRequestOptions = {}): Promise<IUiResponse> {
    return this.request('POST', path, { ...options, body })
  }

  /**
   * Open a page as a browser does, with what it measures (there is no JavaScript
   * here): `await ui.visit('/promo?gclid=abc')`.
   */
  async visit(path: string, options: IUiVisitOptions = {}): Promise<IUiVisit> {
    const headers = { 'User-Agent': A_BROWSER, ...options.headers }
    const response = await fetch(new URL(path, this.baseUrl), { headers })
    const text = await response.text()
    const page: IUiResponse = {
      status: response.status,
      text,
      headers: response.headers,
      json: () => (text ? JSON.parse(text) : null),
    }
    const info = new RegExp(`id="${PAGE_INFO_ID}">(.*?)</script>`).exec(text)?.[1]
    if (!info) return { page, headers }
    const measured = await fetch(new URL(VISIT_ROUTE, this.baseUrl), {
      method: 'POST',
      headers: { ...headers, 'Sec-Fetch-Site': 'same-origin' },
      body: JSON.stringify({
        page: { ...JSON.parse(info), url: response.url, referrer: options.referrer ?? '' },
      }),
    })
    const answer = measured.status === 200 ? await measured.json() : {}
    const cookies = [headers, ...measured.headers.getSetCookie().map(cookieOf)]
    const cookie = cookies
      .map((some: any) => some.Cookie ?? some.cookie)
      .filter(Boolean)
      .join('; ')
    return {
      page,
      headers: {
        ...headers,
        ...(answer.visit && { 'X-Wabot-Visit': answer.visit }),
        ...(cookie && { Cookie: cookie }),
      },
    }
  }

  async request(
    method: string,
    path: string,
    options: IUiRequestOptions = {},
  ): Promise<IUiResponse> {
    const url = new URL(path, this.baseUrl)
    for (const [key, value] of Object.entries(options.query ?? {})) {
      url.searchParams.set(key, value)
    }

    const headers: Record<string, string> = { ...options.headers }
    let body: string | undefined
    if (options.body !== undefined) {
      headers['Content-Type'] = headers['Content-Type'] ?? 'application/json'
      body = JSON.stringify(options.body)
    }

    const response = await fetch(url, {
      method: method.toUpperCase(),
      headers,
      body,
      redirect: options.redirect ?? 'follow',
    })
    const text = await response.text()
    return {
      status: response.status,
      text,
      headers: response.headers,
      json: () => (text ? JSON.parse(text) : null),
    }
  }

  async close(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.server.close((err) => (err ? reject(err) : resolve()))
    })
  }
}

function cookieOf(header: string): { Cookie: string } {
  return { Cookie: header.split(';')[0]! }
}

export function createUiHarness(options: IUiHarnessOptions): Promise<UiHarness> {
  return UiHarness.create(options)
}
