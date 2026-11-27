import * as crypto from 'node:crypto'

/**
 * The address the cmd channel server listens on and `npm run cmd` connects to:
 * one per project, the process's working directory.
 *
 * On Unix it is a socket under `.wabot/`, given relative to the working
 * directory. A socket path lives in a fixed buffer (104 bytes on macOS, 108 on
 * Linux) and Node truncates a longer one without an error, so an absolute path
 * in a deep project would put the socket outside it: where a stale socket
 * survives the cleanup at startup, and where another project's server can answer
 * the client. Server and client both run from the project root, which is what
 * the relative path resolves against.
 */
export function cmdChannelSocketPath(): string {
  if (process.platform === 'win32') {
    const cwdHash = crypto.createHash('sha1').update(process.cwd()).digest('hex').slice(0, 12)
    return `\\\\.\\pipe\\wabot-cmd-channel-${cwdHash}`
  }
  return '.wabot/cmd-channel/socket'
}
