import { type IConstructor } from '@/core/generics'

/** An icon clients may show next to a tool (MCP `icons`). */
export interface IToolIcon {
  /** HTTP(S) URL or `data:` URI. */
  src: string
  mimeType?: string
  /** Sizes like `48x48`, or `any` for scalable formats. */
  sizes?: string[]
  theme?: 'light' | 'dark'
}

/**
 * Behavior hints shown to clients (MCP tool annotations). They are hints for
 * the client's UX — e.g. asking for confirmation before a destructive call —
 * never a security boundary.
 */
export interface IToolHints {
  /** The tool does not modify its environment. */
  readOnly?: boolean
  /** The tool may delete or overwrite data (meaningful when not read-only). */
  destructive?: boolean
  /** Repeating a call with the same arguments has no further effect. */
  idempotent?: boolean
  /** The tool reaches an open world of external entities (web, third-party APIs). */
  openWorld?: boolean
}

export interface IToolOptions extends IToolHints {
  /** Human-readable name shown by clients. */
  title?: string
  /**
   * Model class describing what the tool returns — `[Model]` for an array.
   * Its validators become the tool's output schema, the returned value is
   * checked against it, and MCP clients receive it as `structuredContent`.
   */
  returns?: IConstructor<any> | [IConstructor<any>]
  icons?: IToolIcon[]
}
