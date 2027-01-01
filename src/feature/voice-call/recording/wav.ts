export const SAMPLES_PER_SECOND = 8000
const CHANNELS = 2
export const WAV_BYTES_PER_SECOND = SAMPLES_PER_SECOND * CHANNELS
const MU_LAW = 7
/** What says that the length is not known yet, as other programs do. */
const UNKNOWN = 0xffffffff
export const WAV_HEADER_BYTES = 58

/** The start of a WAV file of two channels in µ-law, that browsers and players take. */
export function wavHeader(audioBytes?: number): Buffer {
  const header = Buffer.alloc(WAV_HEADER_BYTES)
  header.write('RIFF', 0, 'latin1')
  header.writeUInt32LE(audioBytes === undefined ? UNKNOWN : WAV_HEADER_BYTES - 8 + audioBytes, 4)
  header.write('WAVEfmt ', 8, 'latin1')
  header.writeUInt32LE(18, 16)
  header.writeUInt16LE(MU_LAW, 20)
  header.writeUInt16LE(CHANNELS, 22)
  header.writeUInt32LE(SAMPLES_PER_SECOND, 24)
  header.writeUInt32LE(WAV_BYTES_PER_SECOND, 28)
  header.writeUInt16LE(CHANNELS, 32)
  header.writeUInt16LE(8, 34)
  header.write('fact', 38, 'latin1')
  header.writeUInt32LE(4, 42)
  header.writeUInt32LE(audioBytes === undefined ? UNKNOWN : audioBytes / CHANNELS, 46)
  header.write('data', 50, 'latin1')
  header.writeUInt32LE(audioBytes ?? UNKNOWN, 54)
  return header
}

/** The same file, saying how long it is: it was written before anybody knew. */
export function withLength(file: Buffer): Buffer {
  const audio = file.subarray(WAV_HEADER_BYTES)
  const whole = audio.subarray(0, audio.length - (audio.length % CHANNELS))
  return Buffer.concat([wavHeader(whole.length), whole])
}
