import { McpError } from './McpError'

const BASE64_SENTINEL = /^=\?base64\?(.*)\?=$/
const BASE64_BODY = /^[A-Za-z0-9+/]*={0,2}$/
/** RFC 9110 field values: visible ASCII, space and horizontal tab. */
const SAFE_HEADER_VALUE = /^[\x20-\x7E\t]*$/

/**
 * Decode a header value that may use the `=?base64?…?=` sentinel encoding
 * (`Mcp-Name`, `Mcp-Param-*`). Throws `-32020` on invalid characters or a
 * malformed sentinel.
 */
export function decodeMcpHeaderValue(headerName: string, value: string): string {
  if (!SAFE_HEADER_VALUE.test(value)) {
    throw McpError.headerMismatch(`${headerName} header contains invalid characters`)
  }
  const sentinel = BASE64_SENTINEL.exec(value)
  if (!sentinel) {
    return value
  }
  const encoded = sentinel[1]
  if (!BASE64_BODY.test(encoded) || encoded.length % 4 !== 0) {
    throw McpError.headerMismatch(`${headerName} header has a malformed base64 value`)
  }
  return Buffer.from(encoded, 'base64').toString('utf8')
}

/**
 * Check that a header mirrors the body value it must match. `bodyValue`
 * undefined means the body has nothing to mirror, so the header is not
 * expected (a malformed body is reported by the method itself).
 */
export function assertHeaderMatches(
  headerName: string,
  headerValue: string | undefined,
  bodyValue: string | undefined,
  options: { decode?: boolean } = {},
): void {
  if (headerValue === undefined) {
    if (bodyValue !== undefined) {
      throw McpError.headerMismatch(`${headerName} header is required`)
    }
    return
  }
  const value = options.decode
    ? decodeMcpHeaderValue(headerName, headerValue)
    : assertSafe(headerName, headerValue)
  if (bodyValue === undefined || value !== bodyValue) {
    throw McpError.headerMismatch(
      `${headerName} header value '${headerValue}' does not match body value '${bodyValue ?? ''}'`,
    )
  }
}

function assertSafe(headerName: string, value: string): string {
  if (!SAFE_HEADER_VALUE.test(value)) {
    throw McpError.headerMismatch(`${headerName} header contains invalid characters`)
  }
  return value
}
