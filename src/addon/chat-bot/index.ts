// Adapters whose SDK is an optional peer dependency are not exported here: each
// has its own entry point (`@wabot-dev/framework/openai`, `/anthropic`, ...), so
// the root entry never loads an SDK the app did not install. See `exports` in
// package.json and src/entryPoints.unit.test.ts.
export * from './pg'
export * from './in-memory'
export * from './speech'
export * from './wabot'
