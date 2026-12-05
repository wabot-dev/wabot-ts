import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, type Metafile, type Plugin } from 'esbuild'

// Guards what each public entry point (package.json `exports`) loads:
//
// - An optional peer dependency (an integration's SDK, among others) or a piece
//   of app tooling is never reached through static imports, except by the entry
//   that exists for it. One stray `export *` in src/index.ts would otherwise make
//   every app install, load and bundle that SDK again. Lazy `import()` is fine:
//   it only runs when used.
// - Every package an entry can load is a dependency, a peer dependency or app
//   tooling, and Node built-ins use the `node:` prefix.
//
// The graph is read from what `tsc` emits, as the published build does, not from
// the TypeScript sources: decorator metadata keeps imports that look type-only
// (a constructor parameter typed with an SDK class loads that SDK at runtime).

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

interface IPackageJson {
  exports: Record<string, Record<string, string>>
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  peerDependenciesMeta?: Record<string, { optional?: boolean }>
}

const pkg: IPackageJson = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'))

/**
 * Tooling the app installs as its own devDependencies. The framework does not
 * declare these as peers: npm would flag them `devOptional` in the app (a
 * devDependency that is also an optional peer of a production dependency) and
 * `npm ci --omit=dev` would keep them in production installs.
 */
const APP_TOOLING = ['esbuild', 'socket.io-client', 'typescript']

/** The optional peers (or app tooling) each entry that exists for them may load statically. */
const INTEGRATION_SDKS: Record<string, string[]> = {
  './anthropic': ['@anthropic-ai/sdk'],
  './deepseek': ['openai'],
  './google': ['@google/genai'],
  './hubspot': ['@hubspot/api-client'],
  // Loaded lazily by the passkey ceremonies, so a team without passkeys needs no package.
  './mcp-teams': [],
  './mcp-teams/client': ['@simplewebauthn/browser'],
  './openai': ['openai'],
  './openrouter': ['@openrouter/sdk'],
  './slack': ['@slack/bolt'],
  './smtp': ['nodemailer'],
  './telegram': ['grammy'],
  './wasender': ['wasenderapi'],
  './xai': ['openai'],
  // The dev-time CSS module loader compiles with esbuild.
  './ui/css-loader': ['esbuild'],
}

/** Packages a public entry may load only lazily, unless INTEGRATION_SDKS allows it. */
const lazyOnly = new Set([
  ...Object.entries(pkg.peerDependenciesMeta ?? {})
    .filter(([, meta]) => meta.optional)
    .map(([name]) => name),
  ...APP_TOOLING,
])
const loadablePackages = new Set([
  ...Object.keys({ ...pkg.dependencies, ...pkg.peerDependencies }),
  ...APP_TOOLING,
])

function packageName(specifier: string): string {
  const parts = specifier.split('/')
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]
}

/** One `src/...` module (extensionless) per public JS entry: `import` and `browser` conditions. */
function publicEntries(): { subpath: string; module: string }[] {
  const entries: { subpath: string; module: string }[] = []
  for (const [subpath, conditions] of Object.entries(pkg.exports)) {
    for (const condition of ['import', 'browser']) {
      const target = conditions[condition]
      if (!target) continue
      const module = /^\.\/dist\/(src\/.+)\.js$/.exec(target)?.[1]
      const hasSource =
        module !== undefined &&
        ['.ts', '.tsx'].some((ext) => existsSync(path.join(repoRoot, module + ext)))
      assert.ok(hasSource, `${subpath} (${condition}): no source file for ${target}`)
      entries.push({ subpath, module: module! })
    }
  }
  return entries
}

/** Emits the project the way rollup.config.ts does (`tsc --noCheck`) into a temp dir. */
function emitProject(outDir: string): void {
  execFileSync(
    process.execPath,
    [
      path.join(repoRoot, 'node_modules/typescript/bin/tsc'),
      '--project',
      repoRoot,
      '--noCheck',
      '--noEmit',
      'false',
      '--outDir',
      outDir,
      '--rootDir',
      repoRoot,
      '--declaration',
      'false',
      '--sourceMap',
      'false',
    ],
    { stdio: 'pipe' },
  )
}

/**
 * Resolves the `@` / `@/*` path alias (left as is by tsc) inside the emitted
 * tree, and leaves every package import external so the metafile names it.
 */
function graphResolver(outDir: string): Plugin {
  const emitted = (p: string) =>
    [`${p}.js`, path.join(p, 'index.js')].find((candidate) => existsSync(candidate))
  return {
    name: 'entry-points-graph',
    setup(b) {
      b.onResolve({ filter: /.*/ }, (args) => {
        if (args.kind === 'entry-point') return undefined
        const p = args.path
        if (p === '@' || p.startsWith('@/')) {
          const resolved = emitted(path.join(outDir, 'src', p.slice(2)))
          return resolved ? { path: resolved } : undefined
        }
        if (p.startsWith('.') || p.startsWith('/')) return undefined
        return { path: p, external: true }
      })
    },
  }
}

const isLazy = (kind: string) => kind === 'dynamic-import' || kind === 'require-resolve'

/**
 * The packages `entry` loads (specifier → first importing file): through static
 * imports only (`followLazy: false`), or at all (`followLazy: true`).
 */
function packagesLoadedBy(
  metafile: Metafile,
  entry: string,
  followLazy: boolean,
): Map<string, string> {
  const packages = new Map<string, string>()
  const seen = new Set<string>()
  const queue = [entry]
  while (queue.length > 0) {
    const file = queue.shift()!
    if (seen.has(file)) continue
    seen.add(file)
    for (const record of metafile.inputs[file]?.imports ?? []) {
      if (!followLazy && isLazy(record.kind)) continue
      if (!record.external) queue.push(record.path)
      else if (record.path !== '<runtime>' && !packages.has(record.path)) {
        packages.set(record.path, file)
      }
    }
  }
  return packages
}

interface IEntryGraph {
  entries: { subpath: string; file: string }[]
  metafile: Metafile
}

let entryGraph: Promise<IEntryGraph> | undefined
function loadEntryGraph(): Promise<IEntryGraph> {
  entryGraph ??= (async () => {
    const outDir = mkdtempSync(path.join(tmpdir(), 'wabot-entry-points-'))
    try {
      emitProject(outDir)
      const entries = publicEntries().map(({ subpath, module }) => ({
        subpath,
        file: `${module}.js`,
      }))
      const result = await build({
        entryPoints: [...new Set(entries.map((e) => e.file))],
        absWorkingDir: outDir,
        bundle: true,
        write: false,
        metafile: true,
        outdir: 'out',
        platform: 'node',
        format: 'esm',
        logLevel: 'silent',
        plugins: [graphResolver(outDir)],
      })
      return { entries, metafile: result.metafile }
    } finally {
      rmSync(outDir, { recursive: true, force: true })
    }
  })()
  return entryGraph
}

test('entry points: optional peers and app tooling load statically only through their own entry', async () => {
  const { entries, metafile } = await loadEntryGraph()
  const problems: string[] = []
  for (const { subpath, file } of entries) {
    const allowed = new Set(INTEGRATION_SDKS[subpath] ?? [])
    for (const [specifier, importer] of packagesLoadedBy(metafile, file, false)) {
      const name = packageName(specifier)
      if (lazyOnly.has(name) && !allowed.has(name)) {
        problems.push(`${subpath} statically loads '${name}' (from ${importer})`)
      }
    }
  }
  assert.deepEqual(problems, [])
})

test('entry points: every package they can load is declared', async () => {
  const { entries, metafile } = await loadEntryGraph()
  const problems: string[] = []
  for (const { subpath, file } of entries) {
    for (const [specifier, importer] of packagesLoadedBy(metafile, file, true)) {
      if (specifier.startsWith('node:')) continue
      if (!loadablePackages.has(packageName(specifier))) {
        problems.push(`${subpath} loads undeclared package '${specifier}' (from ${importer})`)
      }
    }
  }
  assert.deepEqual(problems, [])
})

test('entry points: each integration entry is published', () => {
  for (const subpath of Object.keys(INTEGRATION_SDKS)) {
    assert.ok(pkg.exports[subpath], `${subpath} is missing from package.json exports`)
  }
})

test('package.json: every peer and every piece of app tooling is also a dev dependency', () => {
  const missing = [...Object.keys(pkg.peerDependencies ?? {}), ...APP_TOOLING].filter(
    (name) => !(pkg.devDependencies ?? {})[name],
  )
  assert.deepEqual(missing, [], 'npm does not install optional peers for this repo on its own')
})

test('package.json: app tooling is never a peer dependency', () => {
  const peers = APP_TOOLING.filter((name) => (pkg.peerDependencies ?? {})[name])
  assert.deepEqual(peers, [], 'apps would keep it in production installs (devOptional)')
})
