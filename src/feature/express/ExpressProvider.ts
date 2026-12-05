import { HttpServerProvider } from '../http'
import express, { type Express } from 'express'
import { Logger } from '@/core/logger'
import { container, singleton } from '@/core/injection'
import { Env } from '@/core/env'

/**
 * Express's `trust proxy` from `WABOT_TRUST_PROXY`, so that behind a load
 * balancer or tunnel `req.ip` (rate limits) and `req.protocol` are the
 * client's and not the proxy's:
 *
 * - a number: how many proxies sit in front of the app (`1` behind one);
 * - addresses or subnets, comma separated (`loopback`, `10.0.0.0/8`);
 * - `true`: every hop is trusted. Only when nothing reaches the app except
 *   through the proxy: anyone else could set `X-Forwarded-For` to any address.
 *
 * Unset (or empty) means no proxy: the address of the connection.
 */
export function parseTrustProxy(value: string | undefined): boolean | number | string | undefined {
  const raw = value?.trim()
  if (!raw) return undefined
  if (raw === 'true') return true
  if (raw === 'false') return false
  if (/^\d+$/.test(raw)) return Number(raw)
  return raw
}

@singleton()
export class ExpressProvider {
  private expressApp: Express | null = null
  private logger = new Logger('wabot:express')

  constructor(private httpServerProvider: HttpServerProvider) {}

  getExpress(): Express {
    if (!this.expressApp) {
      this.expressApp = this.createExpress()
    }
    return this.expressApp
  }

  listen(): void {
    this.httpServerProvider.listen()
  }

  private createExpress() {
    const expressApp = express()
    const trustProxy = parseTrustProxy(
      container.resolve(Env).requireString('WABOT_TRUST_PROXY', { default: '' }),
    )
    if (trustProxy !== undefined) expressApp.set('trust proxy', trustProxy)

    expressApp.use((req, res, next) => {
      const start = process.hrtime()

      res.on('finish', () => {
        const [seconds, nanoseconds] = process.hrtime(start)
        const ms = (seconds * 1000 + nanoseconds / 1e6).toFixed(2)

        this.logger.trace(`${req.method} ${req.originalUrl} ${res.statusCode} - ${ms}ms`)
      })
      next()
    })

    const httpServer = this.httpServerProvider.getHttpServer()
    httpServer.on('request', expressApp)

    return expressApp
  }
}
