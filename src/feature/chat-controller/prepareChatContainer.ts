import { Auth } from '@/core/auth'
import { IConstructor } from '@/core/generics'
import { Container, DependencyContainer } from '@/core/injection'
import { Chat, ChatBot, ChatBotMetadataStore, ChatMemory, ChatRepository } from '@/feature/chat-bot'
import { IMindset, Mindset } from '@/feature/mindset'
import { IMessageContext } from './IMessageContext'

export async function prepareChatContainer(
  container: DependencyContainer,
  messageContext: IMessageContext,
  mindsetCtor?: IConstructor<IMindset>,
): Promise<DependencyContainer> {
  const chatContainer = container.createChildContainer()
  chatContainer.register(Container, { useValue: chatContainer })
  chatContainer.registerInstance(Chat, messageContext.chat)

  const chatRepository = container.resolve(ChatRepository)
  const chatMemory = await chatRepository.findMemory(messageContext.chat.id)

  if (!chatMemory) {
    throw new Error('Not found Chaqt Memory for Chat with Id=' + messageContext.chat.id)
  }
  chatContainer.registerInstance(ChatMemory, chatMemory)

  if (messageContext.authInfo) {
    const auth = chatContainer.resolve(Auth) as Auth<object>
    auth.assign(messageContext.authInfo)
  }

  const chatBotMetadataStore = container.resolve(ChatBotMetadataStore)
  const chatBots = chatBotMetadataStore.getChatBotsMetadata()
  for (const chatBotMetadata of chatBots) {
    chatContainer.beforeResolution(chatBotMetadata.constructor, (a, b) => {
      const subContainer = chatContainer.createChildContainer()
      subContainer.register(Mindset, { useClass: chatBotMetadata.mindsetConstructor })
      const chatBot = subContainer.resolve(ChatBot)
      chatContainer.register(chatBotMetadata.injectionToken, { useValue: chatBot })
    })
  }
  if (mindsetCtor) {
    chatContainer.register(Mindset, { useClass: mindsetCtor })
  }
  return chatContainer
}
