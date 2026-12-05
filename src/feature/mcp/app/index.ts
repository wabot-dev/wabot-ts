// Server-safe surface of MCP Apps. The in-iframe runtime (bridge, hooks,
// widgetRuntime) is published through `@wabot-dev/framework/ui` instead, and
// the bundler (esbuild) is loaded lazily.
export * from './appProtocol'
export * from './widget'
export * from './discoverWidgets'
