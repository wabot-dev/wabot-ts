import alias from '@rollup/plugin-alias'
import commonjs from '@rollup/plugin-commonjs'
import json from '@rollup/plugin-json'
import { nodeResolve } from '@rollup/plugin-node-resolve'
import dts from 'rollup-plugin-dts'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { copyFile, mkdir } from 'node:fs/promises'
import { relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Plugin, RollupOptions } from 'rollup'

const rootDir = fileURLToPath(new URL('.', import.meta.url))
const srcDir = fileURLToPath(new URL('./src', import.meta.url))

// TypeScript 7 ships no JavaScript compiler API, so @rollup/plugin-typescript
// cannot run on it. The sources are emitted once with the native compiler
// (`tsc --noCheck` over the whole program, so decorator metadata names the real
// types) and every module is loaded from that output. `--importHelpers` keeps
// the decorator helpers imported from tslib, as the plugin did. Type checking
// is `npm run types:check`. (rollup-plugin-dts still needs the TypeScript 6
// API, which it finds in @typescript/typescript6.)
const tscOutDir = fileURLToPath(new URL('./node_modules/.cache/rollup-tsc/', import.meta.url))
let tscEmitted = false
const tscEmit = (): Plugin => ({
  name: 'tsc-emit',
  buildStart() {
    if (tscEmitted) return
    execFileSync(
      process.execPath,
      [
        fileURLToPath(new URL('./node_modules/typescript/bin/tsc', import.meta.url)),
        '--project',
        rootDir,
        '--noCheck',
        '--noEmit',
        'false',
        '--outDir',
        tscOutDir,
        '--rootDir',
        rootDir,
        '--declaration',
        'false',
        '--sourceMap',
        'false',
        '--importHelpers',
      ],
      { stdio: 'inherit' },
    )
    tscEmitted = true
  },
  load(id) {
    if (!/\.tsx?$/.test(id) || id.endsWith('.d.ts')) return null
    const output = `${tscOutDir}${relative(rootDir, id).replace(/\.tsx?$/, '.js')}`
    return readFileSync(output, 'utf8')
  },
})

// Resolve the `@` / `@/*` tsconfig path alias to real files, for the JS builds
// and for rollup-plugin-dts (so the emitted `.d.ts` inline internal types
// instead of leaking unresolved `@/...` imports). Extensionless imports resolve
// to `.ts`/`.tsx` through node-resolve's `extensions`.
const srcAlias = () => alias({ entries: [{ find: '@', replacement: srcDir }] })
const sourceExtensions = ['.ts', '.tsx', '.mjs', '.js', '.json']

// `css-modules.d.ts` is a pure ambient declaration file (no imports/exports), so
// rollup-plugin-dts has nothing to bundle from it. Copy it verbatim into dist so
// the package's `./ui/css` types entry resolves for consumers.
const copyCssTypes = (): Plugin => ({
  name: 'copy-css-module-types',
  async writeBundle() {
    const outDir = new URL('./dist/src/ui/', import.meta.url)
    await mkdir(fileURLToPath(outDir), { recursive: true })
    await copyFile(
      fileURLToPath(new URL('./src/ui/css-modules.d.ts', import.meta.url)),
      fileURLToPath(new URL('css-modules.d.ts', outDir)),
    )
  },
})

// Every package declared in package.json stays an import in dist, never inlined:
// inlining would hide it from the app's own install (an optional peer would
// always look installed) and duplicate packages that must be a single copy
// (@opentelemetry/api). devDependencies count too: the tooling the app installs
// itself (esbuild for the CSS loader and the UI bundler, socket.io-client for the
// socket harness) is a devDependency here, not a peer. Which packages src may
// import at all is checked by src/entryPoints.unit.test.ts. Node built-ins can't
// be bundled; declaring them also silences "Unresolved dependencies" in the dts
// build, which has no node-resolve plugin, when a builtin type leaks into a
// public signature (e.g. http.Server).
const packageJson = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))
const declaredPackages = Object.keys({
  ...packageJson.dependencies,
  ...packageJson.peerDependencies,
  ...packageJson.devDependencies,
})
const sharedExternal = (id: string) =>
  id.startsWith('node:') ||
  declaredPackages.some((name) => id === name || id.startsWith(`${name}/`))

// Integrations whose SDK is an optional peer: each is its own public entry
// (`@wabot-dev/framework/<name>` in package.json `exports`), never re-exported
// from the root, so an app only loads the SDKs it imports.
// Also here: the code that runs in the browser, which must not load the root.
const integrationEntries: Record<string, string> = {
  anthropic: 'src/addon/chat-bot/anthropic/index.ts',
  deepseek: 'src/addon/chat-bot/deepseek/index.ts',
  google: 'src/addon/chat-bot/google/index.ts',
  hubspot: 'src/addon/chat-controller/hubspot/index.ts',
  'mcp-teams': 'src/addon/mcp-teams/index.ts',
  'mcp-teams/client': 'src/addon/mcp-teams/client/index.ts',
  openai: 'src/addon/chat-bot/openia/index.ts',
  openrouter: 'src/addon/chat-bot/openrouter/index.ts',
  slack: 'src/addon/chat-controller/slack/index.ts',
  smtp: 'src/addon/email/smtp/index.ts',
  telegram: 'src/addon/chat-controller/telegram/index.ts',
  'voice-client': 'src/addon/voice-call/web/client/index.ts',
  wasender: 'src/addon/chat-controller/whatsapp/wasender/index.ts',
  xai: 'src/addon/chat-bot/xai/index.ts',
}

const libConfig: RollupOptions = {
  input: [
    'src/index.ts',
    'src/testing/index.ts',
    ...Object.values(integrationEntries),
    'src/ui/index.ts',
    'src/ui/client.ts',
    'src/ui/jsx-runtime.ts',
    'src/ui/jsx-dev-runtime.ts',
    'src/addon/ui/preact/preactClientRuntime.ts',
    // Referenced by a runtime path (not a static import) when the bundler
    // generates the nav entry, so it needs to be an explicit input to be emitted.
    'src/feature/ui-controller/bundler/navRuntime.ts',
    // Entry of every MCP App widget bundle, referenced by path by the widget bundler.
    'src/feature/mcp/app/widgetRuntime.ts',
    // CSS module SSR loader: the `--import` entry and its hooks module (the hooks
    // are referenced by a runtime `register()` string, so an explicit input).
    'src/ui/cssModuleLoader.ts',
    'src/ui/cssModuleHooks.ts',
    // CSS module registry (public `./ui/css-runtime`, imported by generated CSS
    // modules) and the shared compile transform.
    'src/ui/cssRegistry.ts',
    'src/ui/cssModuleCompile.ts',
  ],
  plugins: [
    tscEmit(),
    srcAlias(),
    commonjs(),
    nodeResolve({
      preferBuiltins: true,
      extensions: sourceExtensions,
    }),
    json(),
  ],
  external: sharedExternal,
  output: {
    dir: 'dist/src',
    format: 'es',
    preserveModules: true,
    preserveModulesRoot: 'src',
  },
  onwarn: function (warning, handler) {
    if (warning.code === 'THIS_IS_UNDEFINED') {
      return
    }
    handler(warning)
  },
}

const buildScriptConfig: RollupOptions = {
  input: 'src/build/build.ts',
  plugins: [
    tscEmit(),
    srcAlias(),
    commonjs(),
    nodeResolve({ preferBuiltins: true, extensions: sourceExtensions }),
    json(),
  ],
  external: (id) => id === 'tsup' || sharedExternal(id),
  output: {
    file: 'dist/build/build.js',
    format: 'es',
    inlineDynamicImports: true,
  },
  onwarn: function (warning, handler) {
    if (warning.code === 'THIS_IS_UNDEFINED') {
      return
    }
    handler(warning)
  },
}

// The prod build script (dist/build/build.js) is a single inlined bundle, so the
// `new URL('./preactClientRuntime' | './navRuntime' | './widgetRuntime', import.meta.url)` island
// client-entry paths baked into it resolve next to build.js — i.e. dist/build/.
// Emit standalone copies there so esbuild can bundle them into island client
// code during `npm run build` of a consumer project. (dist/src copies from
// libConfig serve the dev path, which resolves relative to dist/src modules.)
const buildRuntimesConfig: RollupOptions = {
  input: {
    preactClientRuntime: 'src/addon/ui/preact/preactClientRuntime.ts',
    navRuntime: 'src/feature/ui-controller/bundler/navRuntime.ts',
    // Entry of MCP App widget bundles (the widget bundler resolves it the same way).
    widgetRuntime: 'src/feature/mcp/app/widgetRuntime.ts',
  },
  plugins: [
    tscEmit(),
    srcAlias(),
    commonjs(),
    nodeResolve({ preferBuiltins: true, extensions: sourceExtensions }),
    json(),
  ],
  external: sharedExternal,
  output: {
    dir: 'dist/build',
    format: 'es',
    entryFileNames: '[name].js',
  },
  onwarn: function (warning, handler) {
    if (warning.code === 'THIS_IS_UNDEFINED') {
      return
    }
    handler(warning)
  },
}

// Bundled `.d.ts` for each public entry (replaces `tsup --dts-only`). Emitted
// alongside the JS into dist/src so the package's `exports` types fields resolve.
const dtsConfig: RollupOptions = {
  input: {
    index: 'src/index.ts',
    'testing/index': 'src/testing/index.ts',
    ...integrationEntries,
    'ui/index': 'src/ui/index.ts',
    'ui/jsx-runtime': 'src/ui/jsx-runtime.ts',
    'ui/jsx-dev-runtime': 'src/ui/jsx-dev-runtime.ts',
    // Public as `@wabot-dev/framework/ui/css-runtime`, and imported by the
    // modules the CSS loader generates, so it needs its own declarations.
    'ui/cssRegistry': 'src/ui/cssRegistry.ts',
  },
  output: {
    dir: 'dist/src',
    format: 'es',
    entryFileNames: '[name].d.ts',
    chunkFileNames: '_dts/[name]-[hash].d.ts',
  },
  external: sharedExternal,
  plugins: [srcAlias(), dts({ respectExternal: false }), copyCssTypes()],
}

export default [libConfig, buildScriptConfig, buildRuntimesConfig, dtsConfig]
