import {
  type IMcpAnnotations,
  type IMcpBlobResourceContents,
  type IMcpContentBlock,
  type IMcpResourceContents,
  type IMcpResourceLink,
  type IMcpTextResourceContents,
} from './protocol'

type Bytes = string | Uint8Array

function base64(data: Bytes): string {
  return typeof data === 'string' ? data : Buffer.from(data).toString('base64')
}

/**
 * Content a tool returns to MCP clients when plain text is not enough:
 * images, audio, links to resources or embedded resources, possibly mixed
 * with text. Callers that are not MCP (a mindset's model) receive the text
 * blocks, with a placeholder for each non-text block.
 *
 * ```typescript
 * return McpContent.of('Here is the chart:', McpContent.image(png, 'image/png'))
 * ```
 */
export class McpContent {
  constructor(readonly blocks: IMcpContentBlock[]) {}

  /** Combine strings, blocks and other `McpContent` values, in order. */
  static of(...parts: (string | McpContent | IMcpContentBlock)[]): McpContent {
    return new McpContent(
      parts.flatMap((part) =>
        typeof part === 'string'
          ? [{ type: 'text' as const, text: part }]
          : part instanceof McpContent
            ? part.blocks
            : [part],
      ),
    )
  }

  static text(text: string, annotations?: IMcpAnnotations): McpContent {
    return new McpContent([{ type: 'text', text, ...(annotations ? { annotations } : {}) }])
  }

  /** An image: raw bytes or an already base64-encoded string. */
  static image(data: Bytes, mimeType: string, annotations?: IMcpAnnotations): McpContent {
    return new McpContent([
      { type: 'image', data: base64(data), mimeType, ...(annotations ? { annotations } : {}) },
    ])
  }

  /** Audio: raw bytes or an already base64-encoded string. */
  static audio(data: Bytes, mimeType: string, annotations?: IMcpAnnotations): McpContent {
    return new McpContent([
      { type: 'audio', data: base64(data), mimeType, ...(annotations ? { annotations } : {}) },
    ])
  }

  /** A link to a resource the client can read (`resources/read`) or fetch. */
  static resourceLink(link: Omit<IMcpResourceLink, 'type'>): McpContent {
    return new McpContent([{ type: 'resource_link', ...link }])
  }

  /** A resource embedded in the result: text, or bytes sent as a base64 blob. */
  static resource(
    resource: { uri: string; mimeType?: string } & ({ text: string } | { blob: Bytes }),
    annotations?: IMcpAnnotations,
  ): McpContent {
    const contents: IMcpResourceContents =
      'text' in resource
        ? { uri: resource.uri, mimeType: resource.mimeType, text: resource.text }
        : { uri: resource.uri, mimeType: resource.mimeType, blob: base64(resource.blob) }
    return new McpContent([
      { type: 'resource', resource: contents, ...(annotations ? { annotations } : {}) },
    ])
  }

  /** What a non-MCP caller (a mindset's model) sees. */
  toToolText(): string {
    return this.blocks
      .map((block) => {
        switch (block.type) {
          case 'text':
            return block.text
          case 'image':
          case 'audio':
            return `[${block.type}: ${block.mimeType}]`
          case 'resource_link':
            return `[resource: ${block.uri}]`
          case 'resource':
            return 'text' in block.resource
              ? block.resource.text
              : `[resource: ${block.resource.uri}]`
        }
      })
      .join('\n')
  }
}

/** One entry of `McpResourceContents`; `uri` defaults to the URI that was read. */
export type IMcpResourcePart =
  | (Omit<IMcpTextResourceContents, 'uri'> & { uri?: string })
  | (Omit<IMcpBlobResourceContents, 'uri'> & { uri?: string })

export interface IMcpResourcePartOptions {
  /** Defaults to the URI that was read. */
  uri?: string
  /** Defaults to the resource's declared MIME type. */
  mimeType?: string
  _meta?: Record<string, unknown>
}

/**
 * What a resource method returns when a plain value is not enough: several
 * contents (a directory read as its files), an explicit MIME type per entry,
 * or `_meta` on the contents.
 *
 * ```typescript
 * return McpResourceContents.of(
 *   McpResourceContents.text(readme, { uri: 'repo://README.md', mimeType: 'text/markdown' }),
 *   McpResourceContents.blob(logo, { uri: 'repo://logo.png', mimeType: 'image/png' }),
 * )
 * ```
 */
export class McpResourceContents {
  constructor(readonly parts: IMcpResourcePart[]) {}

  static of(...parts: McpResourceContents[]): McpResourceContents {
    return new McpResourceContents(parts.flatMap((part) => part.parts))
  }

  static text(text: string, options: IMcpResourcePartOptions = {}): McpResourceContents {
    return new McpResourceContents([{ ...options, text }])
  }

  /** Bytes, sent base64-encoded. */
  static blob(data: Bytes, options: IMcpResourcePartOptions = {}): McpResourceContents {
    return new McpResourceContents([{ ...options, blob: base64(data) }])
  }

  /** The contents for a read of `uri`, filling in the defaults. */
  resolve(uri: string, mimeType: string | undefined): IMcpResourceContents[] {
    return this.parts.map((part) => {
      const resolvedMime = part.mimeType ?? mimeType
      return {
        ...part,
        uri: part.uri ?? uri,
        ...(resolvedMime ? { mimeType: resolvedMime } : {}),
      } as IMcpResourceContents
    })
  }
}
