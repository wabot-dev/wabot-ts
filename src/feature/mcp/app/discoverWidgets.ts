import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { Logger } from '@/core/logger'
import { isWidget, setWidgetSource } from './widget'

/** Files whose default export is a widget. */
export const WIDGET_FILE_PATTERN = /\.widget\.(tsx|jsx)$/

export function isWidgetFile(file: string): boolean {
  return WIDGET_FILE_PATTERN.test(file)
}

/** Widget name from its file: `src/widgets/OrderCard.widget.tsx` → `OrderCard`. */
export function toWidgetName(file: string): string {
  return path.basename(file).replace(WIDGET_FILE_PATTERN, '')
}

const logger = new Logger('wabot:mcp:widgets')

/**
 * Import every `*.widget.tsx` among `files` and stamp each widget with its
 * name and source path, so the MCP server can serve it (bundled on demand).
 * Widget names are file names, so two widget files cannot share one.
 */
export async function discoverWidgets(files: string[]): Promise<string[]> {
  const byName = new Map<string, string>()
  for (const file of files.filter(isWidgetFile)) {
    const absPath = path.resolve(file)
    const name = toWidgetName(absPath)
    const previous = byName.get(name)
    if (previous) {
      throw new Error(`Two widgets are named '${name}': ${previous} and ${absPath}`)
    }
    const mod = await import(pathToFileURL(absPath).href)
    if (!isWidget(mod.default)) {
      logger.warn(`${absPath}: default export is not a defineWidget(); skipping`)
      continue
    }
    setWidgetSource(mod.default, { name, importPath: absPath })
    byName.set(name, absPath)
  }
  return [...byName.keys()]
}
