import { IValidationResult } from '@/core/validation'

export interface IValidateIsUrlOptions {
  /** Schemes allowed, without the colon. Default: `['https', 'http']`. */
  protocols?: string[]
}

const DEFAULT_PROTOCOLS = ['https', 'http']

export function validateIsUrl(
  value: any,
  options?: IValidateIsUrlOptions,
): IValidationResult<string> {
  if (typeof value !== 'string') {
    return { error: { description: 'string value is required' } }
  }
  const protocols = options?.protocols ?? DEFAULT_PROTOCOLS
  let url: URL | undefined
  try {
    url = new URL(value)
  } catch {
    url = undefined
  }
  if (!url || !protocols.includes(url.protocol.slice(0, -1)) || /\s/.test(value)) {
    return {
      error: { description: `must be a URL (${protocols.map((p) => `${p}:`).join(', ')})` },
    }
  }
  return { value }
}
