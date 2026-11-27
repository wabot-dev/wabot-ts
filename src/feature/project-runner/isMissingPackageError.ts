/**
 * Whether `error` is the failure to load `packageName` because it is not
 * installed: Node's `ERR_MODULE_NOT_FOUND` ("Cannot find package 'x' imported
 * from ..."), Bun's equivalent, and the stub the app build bundles for an
 * optional peer that was not installed. A missing file inside an installed
 * package, or a different missing package, does not count. Checked structurally:
 * Bun's resolve error is not guaranteed to be an `Error` instance.
 */
export function isMissingPackageError(error: unknown, packageName: string): boolean {
  if (typeof error !== 'object' || error === null) return false
  const { code, message } = error as { code?: unknown; message?: unknown }
  if (code !== 'ERR_MODULE_NOT_FOUND' && code !== 'MODULE_NOT_FOUND') return false
  if (typeof message !== 'string') return false
  return (
    message.includes(`package '${packageName}'`) || message.includes(`package "${packageName}"`)
  )
}
