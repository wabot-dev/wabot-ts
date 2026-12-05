import type { Express, Request, Response } from 'express'

import { CustomError } from '@/core/error'
import { container, type DependencyContainer } from '@/core/injection'
import { Logger } from '@/core/logger'
import { UPLOAD_PAGE_CSP, uploadPage } from './uploadPage'
import { UPLOAD_ROUTE, UploadRefusedError, Uploads } from './Uploads'

const logger = new Logger('wabot:uploads')
const mounted = new WeakSet<Express>()

/**
 * The route upload links point to (`/_wabot/uploads/<token>/`):
 *
 * - `PUT` with the file as the body (`curl -T file "<url>"`). Its name: the
 *   `X-File-Name` header, else the last path segment (the link ends with `/`,
 *   so curl appends the local file name), else `?name=`, else one guessed from
 *   the bytes;
 * - `GET` (a person opening the link): a page to pick the file;
 * - `OPTIONS`: CORS for views and pages on other origins. The link itself is
 *   the permission, like a presigned URL, so any origin may use it.
 *
 * `run()` and the MCP servers mount it; mount it yourself only without them.
 */
export function mountUploads(app: Express, baseContainer: DependencyContainer = container): void {
  if (mounted.has(app)) return
  mounted.add(app)
  // `/<token>/` (the link) and `/<token>/<name>` (where curl -T sends it).
  const path = [`${UPLOAD_ROUTE}/:token`, `${UPLOAD_ROUTE}/:token/:name`]

  app.options(path, (_req: Request, res: Response) => {
    cors(res)
    res.status(204).end()
  })

  app.get(path, (req: Request, res: Response) => {
    const language = languageOf(req)
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Content-Security-Policy', UPLOAD_PAGE_CSP)
    try {
      const grant = baseContainer.resolve(Uploads).grantOf(String(req.params.token))
      res.type('html').send(uploadPage({ language, grant }))
    } catch (error) {
      const refused = asRefused(error)
      res
        .status(refused.httpCode ?? 400)
        .type('html')
        .send(uploadPage({ language, error: refused }))
    }
  })

  app.put(path, async (req: Request, res: Response) => {
    cors(res)
    res.setHeader('Cache-Control', 'no-store')
    const uploads = baseContainer.resolve(Uploads)
    try {
      const grant = uploads.grantOf(String(req.params.token))
      const declared = Number(req.get('content-length'))
      if (declared > grant.maxBytes) {
        req.resume()
        throw new UploadRefusedError(413, 'UPLOAD_TOO_LARGE', 'The file is too large for this link')
      }
      const bytes = await readBody(req, grant.maxBytes)
      const file = await uploads.receive(grant, {
        name: decodeName(
          req.get('x-file-name') ??
            (req.params.name as string | undefined) ??
            (req.query.name as string | undefined),
        ),
        contentType: req.get('content-type'),
        bytes,
      })
      logger.info(`Received ${file.name} (${file.size} bytes) for ${file.purpose}`)
      res.json({ received: true, name: file.name, size: file.size })
    } catch (error) {
      const refused = asRefused(error)
      if (refused.httpCode === 500) logger.error('Upload failed', error)
      res
        .status(refused.httpCode ?? 400)
        .json({ received: false, code: refused.code, error: refused.message })
    }
  })
}

function cors(res: Response): void {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'PUT, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-File-Name')
  res.setHeader('Access-Control-Max-Age', '600')
}

/** The body, refused past `limit` bytes without reading the rest into memory. */
function readBody(req: Request, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    let done = false
    req.on('data', (chunk: Buffer) => {
      if (done) return
      size += chunk.length
      if (size > limit) {
        done = true
        chunks.length = 0
        req.resume()
        reject(
          new UploadRefusedError(413, 'UPLOAD_TOO_LARGE', 'The file is too large for this link'),
        )
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (!done) resolve(Buffer.concat(chunks))
    })
    req.on('error', (error) => {
      if (!done) reject(error)
    })
  })
}

function decodeName(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

function asRefused(error: unknown): CustomError {
  if (error instanceof CustomError) return error
  return new CustomError({
    httpCode: 500,
    code: 'UPLOAD_FAILED',
    message: 'The file could not be saved',
  })
}

function languageOf(req: Request): 'es' | 'en' {
  return req.acceptsLanguages('en', 'es') === 'es' ? 'es' : 'en'
}
