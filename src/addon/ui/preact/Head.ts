import { declarePageHead, type IPageHead } from '@/feature/ui-controller/document/pageHead'

/**
 * Declare the page's `<title>`, `<html lang>` and `<meta>` tags from inside a
 * view, with the request's own data. Renders nothing where it sits; the
 * document head gets it. What `@view({ title, meta })` declares is the
 * default, and the last `<Head>` rendered wins (a view's over its layout's).
 *
 * ```tsx
 * <Head
 *   title={form.title}
 *   lang={form.language}
 *   meta={[
 *     { name: 'description', content: form.intro },
 *     { property: 'og:title', content: form.title },
 *     { property: 'og:image', content: form.imageUrl },
 *   ]}
 * />
 * ```
 */
export function Head(props: IPageHead): null {
  declarePageHead(props)
  return null
}
