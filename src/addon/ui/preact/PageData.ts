import { declarePageData, type IPageData } from '@/feature/ui-controller/document/pageHead'

/**
 * Say something of this page that is stored with each visit to it, where the app
 * has `@analytics`: the category of a product, the kind of article. Renders
 * nothing. It goes through the browser, so nothing private.
 *
 * ```tsx
 * <PageData category={product.category} inStock={product.stock > 0} />
 * ```
 */
export function PageData(data: IPageData): null {
  declarePageData(data)
  return null
}
