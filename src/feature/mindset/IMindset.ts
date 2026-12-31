export interface IMindsetIdentity {
  name: string
  language: string
  personality?: string
  emotions?: string
}

/** @deprecated use {@link IMindsetModelRef} */
export interface IMindsetLlm {
  provider?: string
  model: string
}

export interface IMindsetModelRef {
  provider?: string
  model: string
  /**
   * The key of a user (`ProviderKeys`) to use it with, and so its provider.
   * Without it, the app's own. If the key fails, the next model of the list is
   * tried, and never this one with the app's key.
   */
  keyId?: string
}

export type IMindsetModelKind =
  | 'llm'
  | 'visionLlm'
  | 'audioLlm'
  | 'realtime'
  | 'speechToText'
  | 'textToSpeech'
  | 'imageGen'
  | 'embedding'

/** A model that says a text, and with which of its voices. */
export interface ISpeechModelRef extends IMindsetModelRef {
  /** The id the provider gives it. */
  voice?: string
}

/** Another provider that says what a realtime model writes. */
export interface ICallVoiceRef extends ISpeechModelRef {
  voice: string
}

export interface IRealtimeModelRef extends IMindsetModelRef {
  /**
   * Whose voice is heard in the call. A text is a voice of the model itself
   * (`'marin'`). With `{ provider, model, voice }` this model listens, thinks and
   * uses the tools, and what it writes is said by that other one.
   */
  voice?: string | ICallVoiceRef
}

export interface IMindsetModels {
  llm?: IMindsetModelRef[]
  visionLlm?: IMindsetModelRef[]
  audioLlm?: IMindsetModelRef[]
  /** Speech to speech: what answers the calls of a `@voiceBot`. Required for one. */
  realtime?: IRealtimeModelRef[]
  speechToText?: IMindsetModelRef[]
  /** What says the replies to voice notes. For the voice of a call, see `realtime`. */
  textToSpeech?: ISpeechModelRef[]
  imageGen?: IMindsetModelRef[]
  embedding?: IMindsetModelRef[]
}

/**
 * The mindset's persona, returned by {@link IMindset.describe} in a single call.
 * `identity` stays structured (the framework reads `name`/`language`); the rest
 * are the labeled prompt sections the framework composes into the system prompt.
 */
export interface IMindsetDescription {
  identity: IMindsetIdentity
  context: string
  skills: string
  limits: string
  workflow: string
}

export interface IMindset {
  /** The persona/instructions of the mindset (identity + prompt sections). */
  describe(): Promise<IMindsetDescription>
  /**
   * Optional: which persona this is, for a mindset that builds several from
   * stored records and uses `@mindset({ cache })`: each key is cached apart.
   * Runs on every message, so it must be cheap (an id already at hand). Without
   * it, the class has one cached persona, shared by every chat.
   */
  cacheKey?(): string | Promise<string>
  /**
   * The optional tools and agents that are on, by name: the ones that the user
   * chose, read from their record. Required with `@mindset({ optionalTools })`
   * or `optionalAgents`. The rest are neither shown to the model nor run. Cached
   * together with `describe()`. A name that is not offered is ignored.
   */
  enabledTools?(): string[] | Promise<string[]>
  /** Models the mindset may use, by kind. */
  models(): Promise<IMindsetModels>
}

/** DI token + throw-everything base, mirroring {@link Agent}. */
export class Mindset implements IMindset {
  describe(): Promise<IMindsetDescription> {
    throw new Error('Method not implemented.')
  }
  models(): Promise<IMindsetModels> {
    throw new Error('Method not implemented.')
  }
}
