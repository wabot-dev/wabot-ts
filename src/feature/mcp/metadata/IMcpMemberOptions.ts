import { type IMcpAnnotations, type IMcpIcon } from '../protocol'

export interface IMcpResourceOptions {
  /** URI of the resource, e.g. `shop://catalog` (RFC 3986). */
  uri: string
  /** Identifier shown by clients. Defaults to the method name. */
  name?: string
  /** Human-readable name. */
  title?: string
  /** What the resource holds; helps the model decide when to read it. */
  description?: string
  /**
   * MIME type of the contents. Defaults by return type: `text/plain` for a
   * string, `application/json` for an object, `application/octet-stream`
   * for bytes.
   */
  mimeType?: string
  /** Size in bytes, if known. */
  size?: number
  annotations?: IMcpAnnotations
  icons?: IMcpIcon[]
  /** How long clients may cache a read, in milliseconds. Default 0 (always re-read). */
  ttlMs?: number
}

export interface IMcpResourceTemplateOptions extends Omit<IMcpResourceOptions, 'uri' | 'size'> {
  /**
   * RFC 6570 URI template, e.g. `shop://orders/{id}`. Supports `{var}`
   * (one path segment) and `{+var}` (may span `/`).
   */
  uriTemplate: string
}

export interface IMcpPromptOptions {
  /** Prompt name. Defaults to the method name. */
  name?: string
  /** Human-readable name. */
  title?: string
  /** What the prompt is for, shown when the user picks one. */
  description?: string
  icons?: IMcpIcon[]
}
