import { type IValidationError } from './contracts'

/** One validation failure, addressed by a dotted path (`items[2].name`). */
export interface IValidationIssue {
  path: string
  message: string
}

/** Flatten a nested validation error into one issue per failing leaf. */
export function flattenValidationError(error: any, path = ''): IValidationIssue[] {
  const out: IValidationIssue[] = []
  if (!error) return out
  if (Array.isArray(error.items)) {
    error.items.forEach((itemErrors: any, idx: number) => {
      if (!itemErrors) return
      const itemPath = `${path}[${idx}]`
      const list = Array.isArray(itemErrors) ? itemErrors : [itemErrors]
      list.forEach((itemError: IValidationError) =>
        out.push(...flattenValidationError(itemError, itemPath)),
      )
    })
    if (out.length > 0) return out
  }
  if (error.properties && typeof error.properties === 'object') {
    for (const propName in error.properties) {
      const propErrors = error.properties[propName]
      const propPath = path ? `${path}.${propName}` : propName
      if (Array.isArray(propErrors)) {
        propErrors.forEach((propError: IValidationError) =>
          out.push(...flattenValidationError(propError, propPath)),
        )
      }
    }
    if (out.length > 0) return out
  }
  if (typeof error.description === 'string') {
    out.push({ path: path || '(root)', message: error.description })
  }
  return out
}
