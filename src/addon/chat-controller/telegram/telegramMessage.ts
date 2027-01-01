import { type Api, BotError, GrammyError, HttpError, InputFile } from 'grammy'
import type { Message } from 'grammy/types'

import { Logger } from '@/core/logger'
import {
  IChatConnection,
  IChatMessage,
  IChatMessageAudio,
  IChatMessageDocument,
  IChatMessageFile,
  IChatMessageImage,
  isChatMessageEmpty,
} from '@/feature/chat-bot'
import { markdownToTelegramHtml } from './markdownToTelegramHtml'
import { telegramChannelName } from './telegramChannelName'

export const TELEGRAM_API = 'https://api.telegram.org'

const logger = new Logger('wabot:telegram-channel')

/** How to reach a bot: its files are not in the methods of `Api`. */
export interface ITelegramBot {
  api: Api
  botToken: string
  apiRoot?: string
}

/**
 * An error of Telegram without what it carries: the token in the address, the
 * secret of the webhook, the bot itself. Logged as it comes, all of it is written.
 */
export function safeTelegramError(error: unknown): unknown {
  const carries =
    error instanceof HttpError || error instanceof GrammyError || error instanceof BotError
  return carries ? new Error(error.message) : error
}

export function telegramConnection(message: Message): IChatConnection {
  return {
    id: message.chat.id.toString(),
    chatType: message.chat.type === 'private' ? 'PRIVATE' : 'GROUP',
    channelName: telegramChannelName,
  }
}

/** The message with its files downloaded, or `null` if the bot can do nothing with it. */
export async function readTelegramMessage(
  bot: ITelegramBot,
  message: Message,
): Promise<IChatMessage | null> {
  const { images, documents, audios } = await readTelegramMedia(bot, message)

  // The bot (ChatBot) transcribes voice notes with the mindset's
  // speechToText model; the channel just carries the audio.
  const read: IChatMessage = {
    senderId: message.from?.id.toString(),
    senderName: message.from?.first_name,
    text: message.text ?? message.caption,
    images: images.length > 0 ? images : undefined,
    documents: documents.length > 0 ? documents : undefined,
    audios: audios.length > 0 ? audios : undefined,
  }
  return isChatMessageEmpty(read) ? null : read
}

export async function readTelegramMedia(
  bot: ITelegramBot,
  message: Message,
): Promise<{
  images: IChatMessageImage[]
  documents: IChatMessageDocument[]
  audios: IChatMessageAudio[]
}> {
  const images: IChatMessageImage[] = []
  const documents: IChatMessageDocument[] = []
  const audios: IChatMessageAudio[] = []

  if (message.photo && message.photo.length > 0) {
    // Photos arrive in multiple sizes; the last entry is the highest resolution.
    const largest = message.photo[message.photo.length - 1]
    const file = await downloadFile(bot, largest.file_id, largest.file_unique_id, 'image/jpeg')
    if (file) images.push(file)
  }

  if (message.document) {
    const doc = message.document
    const mimeType = doc.mime_type ?? 'application/octet-stream'
    const file = await downloadFile(bot, doc.file_id, doc.file_unique_id, mimeType, doc.file_name)
    // An image sent as an uncompressed file still belongs with the images.
    if (file) (mimeType.startsWith('image/') ? images : documents).push(file)
  }

  // Voice notes and audio clips both feed the audio flow.
  const clip = message.voice ?? message.audio
  if (clip) {
    const file = await downloadFile(
      bot,
      clip.file_id,
      clip.file_unique_id,
      clip.mime_type ?? (message.voice ? 'audio/ogg' : 'audio/mpeg'),
      message.audio?.file_name,
    )
    if (file) audios.push(file)
  }

  return { images, documents, audios }
}

/** Send a bot's message to a chat; `topicId` is the one of a group with topics. */
export async function sendTelegramMessage(
  api: Api,
  chatId: string,
  message: IChatMessage,
  topicId?: number,
): Promise<void> {
  const topic = topicId === undefined ? {} : { message_thread_id: topicId }
  if (message.text) {
    await api.sendMessage(chatId, markdownToTelegramHtml(message.text), {
      parse_mode: 'HTML',
      ...topic,
    })
  }
  const audio = message.audios?.[0]
  if (!audio) return
  const { input, asVoice } = telegramAudio(audio)
  if (asVoice) await api.sendVoice(chatId, input, topic)
  else await api.sendAudio(chatId, input, topic)
}

export function telegramAudio(audio: IChatMessageAudio): { input: InputFile; asVoice: boolean } {
  const asVoice = audio.mimeType.includes('ogg') || audio.mimeType.includes('opus')
  const filename = audio.name ?? (asVoice ? 'reply.ogg' : 'reply.mp3')
  const input = audio.base64Url
    ? new InputFile(decodeBase64(audio.base64Url), filename)
    : new InputFile(new URL(audio.publicUrl!), filename)
  return { input, asVoice }
}

function decodeBase64(dataUrl: string): Buffer {
  const base64 = dataUrl.includes(',') ? dataUrl.slice(dataUrl.indexOf(',') + 1) : dataUrl
  return Buffer.from(base64, 'base64')
}

async function downloadFile(
  { api, botToken, apiRoot = TELEGRAM_API }: ITelegramBot,
  fileId: string,
  id: string,
  mimeType: string,
  name?: string,
): Promise<IChatMessageFile | null> {
  try {
    const file = await api.getFile(fileId)
    if (!file.file_path) return null
    const res = await fetch(`${apiRoot}/file/bot${botToken}/${file.file_path}`)
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`)
    const base64 = Buffer.from(await res.arrayBuffer()).toString('base64')
    return { id, name, mimeType, base64Url: `data:${mimeType};base64,${base64}` }
  } catch (err) {
    logger.warn(
      `failed to download telegram file '${id}'`,
      err instanceof Error ? { message: err.message } : { err },
    )
    return null
  }
}
