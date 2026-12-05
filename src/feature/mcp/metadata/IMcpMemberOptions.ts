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

/**
 * One resource listed by an `@mcpResourceList` method. Give the template's
 * variables (`params`) and the URI is built for you, or the full `uri`.
 */
export interface IMcpResourceListEntry {
  /** Values of the template's variables, e.g. `{ id: order.id }`. */
  params?: Record<string, string | number | boolean>
  /** The full URI instead of `params`; it must match the template. */
  uri?: string
  /** Identifier. Defaults to the URI. */
  name?: string
  /** Human-readable name, what clients show. */
  title?: string
  description?: string
  /** Defaults to the template's. */
  mimeType?: string
  /** Size in bytes, if known. */
  size?: number
  /** Defaults to the template's. */
  annotations?: IMcpAnnotations
  /** Defaults to the template's. */
  icons?: IMcpIcon[]
}

export interface IMcpResourceListOptions<T = any> {
  /** Items per page, passed to the method as `limit`. Default 100. */
  pageSize?: number
  /** How long clients may cache a page of the list, in milliseconds. Default 0. */
  ttlMs?: number
  /**
   * Turn each item the method returns — an entity, a row — into a listed
   * resource, so the method can return a repository page as is. Without it,
   * the items must already be `IMcpResourceListEntry`s.
   */
  entry?: (item: T) => IMcpResourceListEntry
}

/** What a completion method gets besides the typed value. */
export interface IMcpCompletionContext {
  /** The argument being completed (one method may complete several). */
  argument: string
  /** Values the user already chose for the other arguments, as strings. */
  arguments: Record<string, string>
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
