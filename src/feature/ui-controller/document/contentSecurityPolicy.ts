/**
 * Content-Security-Policy directives: directive → sources. Each source is
 * written as in the header: `'self'`, `https:`, `https://fonts.gstatic.com`,
 * `data:`.
 */
export type IContentSecurityPolicy = Record<string, string[]>

/**
 * What a page with a `csp` starts from. Scripts only from this origin (the
 * framework's own are files: islands, navigation; its bootstrap is JSON data).
 * Styles may be inline, because server-rendered CSS modules and `style`
 * attributes are. No plugins, no `<base>`, forms only to this origin, framed
 * only by this origin.
 */
export const BASE_CONTENT_SECURITY_POLICY: Readonly<IContentSecurityPolicy> = Object.freeze({
  'default-src': ["'self'"],
  'script-src': ["'self'"],
  'style-src': ["'self'", "'unsafe-inline'"],
  'img-src': ["'self'", 'data:'],
  'font-src': ["'self'"],
  'connect-src': ["'self'"],
  'object-src': ["'none'"],
  'base-uri': ["'none'"],
  'form-action': ["'self'"],
  'frame-ancestors': ["'self'"],
})

/** In development the live-reload client is an inline script reaching another port. */
const DEV_ALLOWANCES: IContentSecurityPolicy = {
  'script-src': ["'unsafe-inline'"],
  'connect-src': ['http:', 'https:'],
}

/**
 * The `Content-Security-Policy` header of a page: the base, plus the sources
 * each layer adds (controller, then view). A list with `'none'` replaces the
 * directive instead (`'frame-ancestors': ["'none'"]`). `undefined` when no
 * layer declares one: the framework adds no CSP on its own.
 */
export function contentSecurityPolicy(
  layers: (IContentSecurityPolicy | undefined)[],
  options: { dev?: boolean } = {},
): string | undefined {
  const declared = layers.filter((layer): layer is IContentSecurityPolicy => !!layer)
  if (declared.length === 0) return undefined
  const policy = new Map<string, string[]>(
    Object.entries(BASE_CONTENT_SECURITY_POLICY).map(([name, sources]) => [name, [...sources]]),
  )
  for (const layer of [...declared, ...(options.dev ? [DEV_ALLOWANCES] : [])]) {
    for (const [rawName, sources] of Object.entries(layer)) {
      const name = rawName.trim().toLowerCase()
      if (!/^[a-z-]+$/.test(name)) throw new Error(`csp: '${rawName}' is not a directive name`)
      for (const source of sources) {
        if (/[;,\s]/.test(source)) {
          throw new Error(`csp: '${source}' in ${name} is not one source (no spaces, ; or ,)`)
        }
      }
      if (sources.includes("'none'")) {
        policy.set(name, ["'none'"])
        continue
      }
      const current = (policy.get(name) ?? []).filter((source) => source !== "'none'")
      policy.set(name, [...new Set([...current, ...sources])])
    }
  }
  return [...policy]
    .map(([name, sources]) => (sources.length ? `${name} ${sources.join(' ')}` : name))
    .join('; ')
}
