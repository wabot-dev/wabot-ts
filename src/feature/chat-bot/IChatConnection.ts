export interface IChatConnection {
  chatType: 'GROUP' | 'PRIVATE'
  channelName: string
  id: string
  /**
   * Which one of several channels of the same kind (two Telegram bots, two
   * WhatsApp numbers) the chat belongs to. Without it, someone who writes to
   * both has one conversation, shared between them.
   */
  channelId?: string
}
