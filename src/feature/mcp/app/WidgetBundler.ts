import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

/** The browser runtime every widget bundle starts from. */
const WIDGET_RUNTIME = fileURLToPath(new URL('./widgetRuntime', import.meta.url))

const ENTRY_NAMESPACE = 'wabot-widget-entry'

export interface IWidgetBuildOptions {
  /** Absolute path of the `*.widget.tsx` module. */
  importPath: string
  /** Widget name, the document title and the `appInfo` it reports. */
  name: string
  title?: string
  /** Minify for production. */
  minify?: boolean
  /** Project root. Default `process.cwd()`. */
  cwd?: string
  /** Extra esbuild import aliases (in-repo development). */
  alias?: Record<string, string>
}

/** Make text safe inside a `<script>` / `<style>` element. */
function escapeClosingTag(code: string, tag: 'script' | 'style'): string {
  return code.replace(new RegExp(`</(${tag})`, 'gi'), '<\\/$1')
}

function escapeHtml(text: string): string {
  return text.replace(
    /[&<>"]/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!,
  )
}

/**
 * Builds a widget into ONE self-contained HTML document: the component, the
 * widget runtime, Preact and every imported stylesheet and small asset are
 * inlined. Hosts render views under a CSP that blocks the network by
 * default, so a view must not depend on fetching its own code.
 */
export async function buildWidgetHtml(options: IWidgetBuildOptions): Promise<string> {
  const cwd = options.cwd ?? process.cwd()
  const entry =
    `import Widget from ${JSON.stringify(options.importPath)}\n` +
    `import { mountWidget } from ${JSON.stringify(WIDGET_RUNTIME)}\n` +
    `mountWidget(Widget, { name: ${JSON.stringify(options.name)} })\n`

  const result = await esbuild.build({
    entryPoints: [`${ENTRY_NAMESPACE}:${options.name}`],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: 'es2020',
    outdir: path.join(cwd, '.wabot-widgets'),
    absWorkingDir: cwd,
    minify: options.minify ?? false,
    legalComments: 'none',
    jsx: 'automatic',
    jsxImportSource: 'preact',
    alias: options.alias,
    define: {
      'process.env.NODE_ENV': JSON.stringify(options.minify ? 'production' : 'development'),
    },
    loader: {
      '.module.css': 'local-css',
      '.svg': 'dataurl',
      '.png': 'dataurl',
      '.jpg': 'dataurl',
      '.jpeg': 'dataurl',
      '.gif': 'dataurl',
      '.webp': 'dataurl',
    },
    logLevel: 'silent',
    plugins: [
      {
        name: 'wabot-widget-entry',
        setup(build) {
          build.onResolve({ filter: new RegExp(`^${ENTRY_NAMESPACE}:`) }, (args) => ({
            path: args.path,
            namespace: ENTRY_NAMESPACE,
          }))
          build.onLoad({ filter: /.*/, namespace: ENTRY_NAMESPACE }, () => ({
            contents: entry,
            loader: 'js',
            resolveDir: path.dirname(options.importPath),
          }))
        },
      },
    ],
  })

  const js = result.outputFiles.filter((f) => f.path.endsWith('.js')).map((f) => f.text)
  const css = result.outputFiles.filter((f) => f.path.endsWith('.css')).map((f) => f.text)
  const title = escapeHtml(options.title ?? options.name)

  return (
    '<!doctype html>\n' +
    '<html>\n<head>\n' +
    '<meta charset="utf-8">\n' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
    `<title>${title}</title>\n` +
    (css.length > 0 ? `<style>\n${escapeClosingTag(css.join('\n'), 'style')}</style>\n` : '') +
    '</head>\n<body>\n<div id="root"></div>\n' +
    `<script>\n${escapeClosingTag(js.join('\n'), 'script')}</script>\n` +
    '</body>\n</html>\n'
  )
}
