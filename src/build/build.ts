import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, extname, isAbsolute, parse, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'
import { scanProjectFiles } from '@/feature/project-runner/scanner'
import { isIslandFile, toIslandId } from '@/feature/ui-controller/island/IslandRegistry'
import { UiBundler } from '@/feature/ui-controller/bundler'
import { PreactRenderer } from '@/addon/ui/preact'
import { buildCssAssetSource, buildCssModuleSource } from '@/ui/cssModuleCompile'
import { isWidgetFile, toWidgetName } from '@/feature/mcp/app/discoverWidgets'
import { buildWidgetHtml } from '@/feature/mcp/app/WidgetBundler'
import {
  generateEntry,
  generateIslandsRegistration,
  generateManifest,
  generateWidgetsRegistration,
} from './manifest'

/**
 * esbuild plugin so the bundled server resolves stylesheets exactly like the SSR
 * loader does in dev: `*.module.css` → scoped class map, plain `*.css` → a
 * cacheable asset URL (registers its CSS, served at /_wabot/css/<hash>.css).
 */
const cssModulesPlugin: esbuild.Plugin = {
  name: 'wabot-css-modules',
  setup(build) {
    build.onLoad({ filter: /\.module\.css$/ }, async (args) => ({
      contents: await buildCssModuleSource(args.path),
      loader: 'js',
    }))
    build.onLoad({ filter: /\.css$/ }, async (args) => ({
      contents: await buildCssAssetSource(args.path),
      loader: 'js',
    }))
  },
}

/**
 * The project's `tsc`: the native executable TypeScript 7 ships in its platform
 * package (located the way its own `bin/tsc` locates it), else that script run
 * on Node, which is also how TypeScript 6 and earlier run.
 */
function findTsc(cwd: string): { command: string; args: string[] } {
  let pkgJson: string
  try {
    pkgJson = createRequire(resolve(cwd, 'package.json')).resolve('typescript/package.json')
  } catch {
    throw new Error('wabot build: TypeScript is not installed (npm install -D typescript)')
  }
  try {
    const platformPkg = createRequire(pkgJson).resolve(
      `@typescript/typescript-${process.platform}-${process.arch}/package.json`,
    )
    const exe = resolve(
      dirname(platformPkg),
      'lib',
      process.platform === 'win32' ? 'tsc.exe' : 'tsc',
    )
    if (existsSync(exe)) return { command: exe, args: [] }
  } catch {
    // No native compiler for this platform: run the JavaScript entry point.
  }
  return { command: process.execPath, args: [resolve(dirname(pkgJson), 'bin', 'tsc')] }
}

const TSC_OUTPUT_EXTENSIONS: Record<string, string> = {
  '.ts': '.js',
  '.tsx': '.jsx',
  '.mts': '.mjs',
  '.cts': '.cjs',
}

interface ITscEmitter {
  /** Where the emitted JavaScript for a source file lands. */
  outputFor(file: string): string
  /** Emits `files` and everything they import. */
  emit(files: string[]): void
}

/**
 * The decorator metadata pass, run by the project's own compiler. TypeScript 7
 * has no JavaScript API to transpile with, so `tsc --noCheck` emits from a
 * config that extends the project's tsconfig and lists the files to emit. The
 * compiler sees the whole program, so `design:paramtypes` names the actual
 * types. Output is ES modules with JSX preserved (esbuild applies the same
 * automatic runtime it uses for every other file), with the decorator options
 * on unless the tsconfig says otherwise, as in dev (@yucacodes/ts). Outputs
 * mirror absolute source paths under `outDir`.
 */
function createTscEmitter(options: {
  cwd: string
  tsconfigPath: string | undefined
  outDir: string
  sourcemap: boolean
}): ITscEmitter {
  const tsc = findTsc(options.cwd)
  const rootDir = parse(options.outDir).root
  let configs = 0

  const run = (args: string[]) =>
    execFileSync(tsc.command, [...tsc.args, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })

  return {
    outputFor(file) {
      const extension = extname(file)
      const mirrored = resolve(options.outDir, relative(rootDir, file))
      return mirrored.slice(0, -extension.length) + TSC_OUTPUT_EXTENSIONS[extension]
    },
    emit(files) {
      mkdirSync(options.outDir, { recursive: true })
      const configPath = resolve(options.outDir, `tsconfig.${configs++}.json`)
      const config: Record<string, unknown> = { files, include: [] }
      if (options.tsconfigPath) config.extends = options.tsconfigPath
      writeFileSync(configPath, JSON.stringify(config))
      try {
        const shown = JSON.parse(run(['--project', configPath, '--showConfig'])) as {
          compilerOptions?: { experimentalDecorators?: boolean; emitDecoratorMetadata?: boolean }
        }
        const compilerOptions = shown.compilerOptions ?? {}
        const flags = [
          '--noCheck',
          '--outDir',
          options.outDir,
          '--rootDir',
          rootDir,
          '--module',
          'esnext',
          '--jsx',
          'preserve',
          '--noEmit',
          'false',
          '--noEmitOnError',
          'false',
          '--declaration',
          'false',
          '--declarationMap',
          'false',
          '--emitDeclarationOnly',
          'false',
          '--composite',
          'false',
          '--incremental',
          'false',
          '--allowImportingTsExtensions',
          'false',
          '--sourceMap',
          'false',
          '--pretty',
          'false',
        ]
        if (options.sourcemap) {
          flags.push(
            '--inlineSourceMap',
            '--inlineSources',
            '--sourceRoot',
            pathToFileURL(rootDir).href,
          )
        } else {
          flags.push('--inlineSourceMap', 'false')
        }
        if (compilerOptions.experimentalDecorators === undefined) {
          flags.push('--experimentalDecorators')
        }
        if (
          compilerOptions.emitDecoratorMetadata === undefined &&
          compilerOptions.experimentalDecorators !== false
        ) {
          flags.push('--emitDecoratorMetadata')
        }
        run(['--project', configPath, ...flags])
      } catch (error) {
        const { stdout, stderr } = error as { stdout?: string; stderr?: string }
        throw new Error(
          `wabot build: tsc could not emit the project\n${stdout ?? ''}${stderr ?? ''}`,
        )
      }
    },
  }
}

/**
 * esbuild plugin that restores `emitDecoratorMetadata`, which esbuild does not
 * implement. Without it every bundled class loses `design:paramtypes`: the
 * container cannot build a constructor with dependencies ("TypeInfo not known
 * for X") and views, actions, REST and socket handlers receive no DTO. Files that
 * may carry decorators load from the compiler's output; the rest keep esbuild's
 * own loader.
 */
function decoratorMetadataPlugin(emitter: ITscEmitter): esbuild.Plugin {
  return {
    name: 'wabot-decorator-metadata',
    setup(build) {
      build.onLoad({ filter: /\.tsx?$/ }, async (args) => {
        const source = await readFile(args.path, 'utf-8')
        // No `@`, no decorator: nothing to emit metadata for.
        if (!source.includes('@')) return undefined
        const output = emitter.outputFor(args.path)
        // A file esbuild reached but the compiler's program did not (a
        // resolution only esbuild makes): emit it on its own.
        if (!existsSync(output)) emitter.emit([args.path])
        return {
          contents: await readFile(output, 'utf-8'),
          loader: args.path.endsWith('.tsx') ? 'jsx' : 'js',
        }
      })
    },
  }
}

/** The framework's package root: `dist/build/build.js` and `src/build/build.ts` both sit two levels below it. */
const frameworkRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

const MISSING_PACKAGE_NAMESPACE = 'wabot-missing-package'

/** The optional peer dependencies the framework declares (each integration's SDK, among others). */
async function readOptionalPeers(): Promise<string[]> {
  const pkg = await readJsonIfExists<{
    peerDependenciesMeta?: Record<string, { optional?: boolean }>
  }>(resolve(frameworkRoot, 'package.json'))
  return Object.entries(pkg?.peerDependenciesMeta ?? {})
    .filter(([, meta]) => meta.optional)
    .map(([name]) => name)
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * esbuild plugin for the framework's optional peer dependencies the app did not
 * install. The framework still reaches some of them, through lazy imports only
 * (the default LLM adapters, `@opentelemetry/api`), so the build must not fail:
 * each missing package bundles as a module that throws when it loads the error
 * Node raises for a package that is not installed (`ERR_MODULE_NOT_FOUND`,
 * `Cannot find package '<name>'`). The code that loads it lazily handles it as
 * it does in dev. Imports from the app's own code resolve as usual, so a package
 * the app imports and forgot to install still fails the build.
 */
function missingOptionalPeersPlugin(packages: string[]): esbuild.Plugin {
  return {
    name: 'wabot-missing-optional-peers',
    setup(build) {
      if (packages.length === 0) return
      const filter = new RegExp(`^(${packages.map(escapeRegExp).join('|')})(/.*)?$`)
      let realFrameworkRoot = frameworkRoot
      try {
        realFrameworkRoot = realpathSync(frameworkRoot)
      } catch {
        // Keep the unresolved path.
      }
      const fromFramework = (importer: string) =>
        importer.startsWith(realFrameworkRoot + sep) &&
        !importer.slice(realFrameworkRoot.length).includes(`${sep}node_modules${sep}`)

      build.onResolve({ filter }, async (args) => {
        if (args.pluginData?.wabotOptionalPeer || !fromFramework(args.importer)) return undefined
        const resolved = await build.resolve(args.path, {
          kind: args.kind,
          importer: args.importer,
          resolveDir: args.resolveDir,
          pluginData: { wabotOptionalPeer: true },
        })
        if (resolved.errors.length === 0) {
          return {
            path: resolved.path,
            external: resolved.external,
            namespace: resolved.namespace,
            sideEffects: resolved.sideEffects,
            suffix: resolved.suffix,
          }
        }
        const name = filter.exec(args.path)![1]
        return { path: name, namespace: MISSING_PACKAGE_NAMESPACE }
      })
      build.onLoad({ filter: /.*/, namespace: MISSING_PACKAGE_NAMESPACE }, (args) => {
        const message =
          `Cannot find package '${args.path}': it is an optional dependency of ` +
          `${FRAMEWORK_PACKAGE} and was not installed when this app was built ` +
          `(npm install ${args.path}, then build again)`
        return {
          contents: `throw Object.assign(new Error(${JSON.stringify(message)}), { code: 'ERR_MODULE_NOT_FOUND' })`,
          loader: 'js',
        }
      })
    },
  }
}

export interface IBuildConfig {
  entry?: string
  directories?: string[]
  exclude?: string[]
  outDir?: string
  sourcemap?: boolean
  minify?: boolean
  external?: string[]
}

const FRAMEWORK_PACKAGE = '@wabot-dev/framework'
// Its own folder, which is deleted: in development `.wabot` has the data of the app.
const MANIFEST_DIRNAME = '.wabot/build'

async function readJsonIfExists<T = unknown>(path: string): Promise<T | null> {
  if (!existsSync(path)) return null
  const raw = await readFile(path, 'utf-8')
  return JSON.parse(raw) as T
}

export async function loadBuildConfig(cwd: string): Promise<IBuildConfig> {
  const fromFile = await readJsonIfExists<IBuildConfig>(resolve(cwd, 'wabot.build.json'))
  if (fromFile) return fromFile
  const pkg = await readJsonIfExists<{ wabot?: IBuildConfig }>(resolve(cwd, 'package.json'))
  return pkg?.wabot ?? {}
}

function absolutize(cwd: string, p: string): string {
  return isAbsolute(p) ? p : resolve(cwd, p)
}

export interface IBuildOptions {
  cwd?: string
  keep?: boolean
}

export async function runBuild(options: IBuildOptions = {}): Promise<void> {
  const cwd = options.cwd ?? process.cwd()
  const config = await loadBuildConfig(cwd)

  const entry = config.entry ? absolutize(cwd, config.entry) : absolutize(cwd, './src/_run_.ts')
  const directories = config.directories ?? ['src']
  const exclude = config.exclude ?? []
  const outDir = absolutize(cwd, config.outDir ?? './dist')
  const sourcemap = config.sourcemap ?? true
  const minify = config.minify ?? false

  const manifestDir = resolve(cwd, MANIFEST_DIRNAME)
  await mkdir(manifestDir, { recursive: true })

  const prevCwd = process.cwd()
  let discovered: string[]
  try {
    process.chdir(cwd)
    discovered = await scanProjectFiles({ directories, exclude })
  } finally {
    process.chdir(prevCwd)
  }

  const entryResolved = existsSync(entry) ? entry : null
  const filesForManifest = discovered.filter((f) => f !== entry)

  const islands = filesForManifest.filter(isIslandFile).map((absFile) => ({
    absFile,
    id: toIslandId(relative(cwd, absFile).split(sep).join('/')),
  }))
  const hasIslands = islands.length > 0

  // MCP App widgets: each is built into one self-contained HTML document,
  // embedded in the server bundle (no widget assets to deploy or serve).
  const widgetFiles = filesForManifest.filter(isWidgetFile)
  const widgetNames = new Map<string, string>()
  for (const absFile of widgetFiles) {
    const name = toWidgetName(absFile)
    const previous = widgetNames.get(name)
    if (previous) {
      throw new Error(`Two widgets are named '${name}': ${previous} and ${absFile}`)
    }
    widgetNames.set(name, absFile)
  }
  const widgets = await Promise.all(
    widgetFiles.map(async (absFile) => {
      const name = toWidgetName(absFile)
      return {
        absFile,
        name,
        html: await buildWidgetHtml({ importPath: absFile, name, minify: true, cwd }),
      }
    }),
  )
  const hasWidgets = widgets.length > 0

  const manifestSrc = generateManifest(filesForManifest, manifestDir)
  const entrySrc = generateEntry(
    manifestDir,
    entryResolved,
    FRAMEWORK_PACKAGE,
    hasIslands,
    hasWidgets,
  )

  await writeFile(resolve(manifestDir, 'manifest.ts'), manifestSrc, 'utf-8')
  await writeFile(resolve(manifestDir, 'entry.ts'), entrySrc, 'utf-8')
  if (hasIslands) {
    await writeFile(
      resolve(manifestDir, 'islands.ts'),
      generateIslandsRegistration(islands, manifestDir, FRAMEWORK_PACKAGE),
      'utf-8',
    )
  }
  if (hasWidgets) {
    await writeFile(
      resolve(manifestDir, 'widgets.ts'),
      generateWidgetsRegistration(widgets, manifestDir, FRAMEWORK_PACKAGE),
      'utf-8',
    )
  }

  const tsconfigPath = existsSync(resolve(cwd, 'tsconfig.json'))
    ? resolve(cwd, 'tsconfig.json')
    : undefined

  try {
    await rm(outDir, { recursive: true, force: true })
    const emitter = createTscEmitter({
      cwd,
      tsconfigPath,
      outDir: resolve(manifestDir, 'tsc'),
      sourcemap,
    })
    emitter.emit([
      resolve(manifestDir, 'entry.ts'),
      ...(hasIslands ? [resolve(manifestDir, 'islands.ts')] : []),
      ...(hasWidgets ? [resolve(manifestDir, 'widgets.ts')] : []),
    ])
    // Bundle the server with esbuild directly (not tsup): tsup ignores the JSX
    // runtime config and forces classic `React.createElement` (→ "React is not
    // defined" for views), and its CSS pipeline swallows `*.module.css`. esbuild
    // gives us the automatic JSX runtime and lets the CSS-module plugin run.
    await esbuild.build({
      entryPoints: [resolve(manifestDir, 'entry.ts')],
      outfile: resolve(outDir, 'entry.js'),
      bundle: true,
      format: 'esm',
      platform: 'node',
      target: 'node20',
      sourcemap,
      minify,
      // Decorated classes compile to `let X = class X {}`; to bundle them esbuild
      // renames the inner binding (`X2`), which is what `X.name` returns. Logs,
      // chat channel routes and anything keyed by a constructor name read it.
      keepNames: true,
      jsx: 'automatic',
      jsxImportSource: 'preact',
      tsconfig: tsconfigPath,
      external: config.external ?? ['pg'],
      plugins: [
        missingOptionalPeersPlugin(await readOptionalPeers()),
        cssModulesPlugin,
        decoratorMetadataPlugin(emitter),
      ],
      // ESM output: provide `require` so bundled CommonJS deps (e.g. `debug`,
      // which does `require('tty')`) work instead of hitting esbuild's dynamic
      // require shim.
      banner: {
        js: "import { createRequire as __wabotCreateRequire } from 'node:module'; const require = __wabotCreateRequire(import.meta.url);",
      },
      logLevel: 'warning',
    })

    // Emit island client bundles.
    if (hasIslands) {
      const uiOut = resolve(outDir, 'ui')
      const bundler = new UiBundler({
        islands: islands.map(({ absFile, id }) => ({
          id,
          importPath: absFile,
          relPath: relative(cwd, absFile).split(sep).join('/'),
        })),
        client: new PreactRenderer().client!,
        cwd,
      })
      const uiManifest = await bundler.buildProd(uiOut)
      await writeFile(resolve(uiOut, 'manifest.json'), JSON.stringify(uiManifest, null, 2), 'utf-8')
    }
  } finally {
    if (!options.keep) {
      await rm(manifestDir, { recursive: true, force: true })
    }
  }
}

function isMainModule(): boolean {
  const argvEntry = process.argv[1]
  if (!argvEntry) return false
  try {
    return realpathSync(argvEntry) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (isMainModule()) {
  const keep = process.argv.includes('--keep')
  runBuild({ keep }).catch((err) => {
    console.error(err instanceof Error ? err.message : err)
    process.exit(1)
  })
}
