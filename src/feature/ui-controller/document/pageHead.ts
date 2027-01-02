import { AsyncLocalStorage } from 'node:async_hooks'

/** A `<meta>` tag: `name=` (description, robots…) or `property=` (Open Graph: og:title…). */
export type IHeadMeta = { name: string; content: string } | { property: string; content: string }

/** What a page says about its own document, from inside its JSX (`<Head>`). */
export interface IPageHead {
  /** `<title>`. */
  title?: string
  /** `<html lang>`: the language the page is written in, e.g. `es`. */
  lang?: string
  /** `<meta>` tags; one with the same `name` / `property` as an earlier one replaces it. */
  meta?: IHeadMeta[]
}

/** What the app says of a page, for `@analytics` (`<PageData>`). */
export type IPageData = Record<string, string | number | boolean>

const current = new AsyncLocalStorage<{ head: IPageHead; data?: IPageData }>()

/**
 * Run a render collecting what its `<Head>` elements declare. Works with sync
 * and async renderers alike: each request collects its own.
 */
export async function collectPageHead<T>(
  render: () => T | Promise<T>,
): Promise<{ result: T; head: IPageHead; data?: IPageData }> {
  const page: { head: IPageHead; data?: IPageData } = { head: {} }
  const result = await current.run(page, render)
  return { result, ...page }
}

/** Add to what is stored with each visit to the page being rendered. Called by `<PageData>`. */
export function declarePageData(data: IPageData): void {
  const page = current.getStore()
  if (page) page.data = { ...page.data, ...data }
}

/**
 * Add to the head of the page being rendered: a later title or lang wins, and
 * meta tags merge by `name` / `property`. Outside a render it does nothing.
 * Called by `<Head>`; a renderer other than Preact can call it from its own.
 */
export function declarePageHead(declared: IPageHead): void {
  const head = current.getStore()?.head
  if (!head) return
  if (declared.title !== undefined) head.title = declared.title
  if (declared.lang !== undefined) head.lang = declared.lang
  if (declared.meta?.length) head.meta = mergeMeta(head.meta ?? [], declared.meta)
}

/** `meta` with each tag of `more` replacing the one with its key, or added. */
export function mergeMeta(meta: IHeadMeta[], more: IHeadMeta[]): IHeadMeta[] {
  const byKey = new Map(meta.map((tag) => [metaKey(tag), tag]))
  for (const tag of more) byKey.set(metaKey(tag), tag)
  return [...byKey.values()]
}

function metaKey(tag: IHeadMeta): string {
  return 'property' in tag ? `property:${tag.property}` : `name:${tag.name}`
}
