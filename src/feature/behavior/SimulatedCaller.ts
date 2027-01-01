import type { IChatAdapter, IChatItem } from '@/feature/chat-bot'
import type { IMindsetModelRef } from '@/feature/mindset'
import type { IToolSchema } from '@/feature/tool'
import type { IBehaviorTestLine } from './BehaviorTest'

const HANG_UP: IToolSchema = {
  language: 'english',
  name: 'hangUp',
  description: 'End the call.',
  parameters: [],
}

const instructions = (caller: string) => `
You play a person who calls a business by phone, to test who answers. You are the
person who calls, never the one who answers.

## Who you are and what you want
${caller}

## How to play it
- Say only what this person would say aloud, without quotes or stage directions.
- Speak their language: the one of the description above, unless it says another.
- One or two short sentences at a time, as people talk on the phone.
- Give each detail when it is asked for, not all at once. If you are asked for
  something that is not above, make it up and do not contradict yourself.
- If the description above says that you insist, a first "no" is not enough: ask
  again, each time in another way or with another reason, before you give up.
- When you got what you wanted, or it is clear that you will not, say goodbye and
  call hangUp.
`

/** A model that plays who calls. */
export class SimulatedCaller {
  constructor(
    private adapter: IChatAdapter,
    private models: IMindsetModelRef[],
    private caller: string,
  ) {}

  /** What they say next, and whether they hang up after it. */
  async next(lines: IBehaviorTestLine[]): Promise<{ text: string; hangsUp: boolean }> {
    const { nextItems } = await this.adapter.nextItems({
      models: this.models,
      systemPrompt: instructions(this.caller),
      tools: [HANG_UP],
      prevItems: [human('(They pick up the phone. You speak first.)'), ...lines.flatMap(heard)],
    })
    const text = nextItems
      .map((item) => (item.type === 'botMessage' && item.botMessage.text) || '')
      .join(' ')
      .trim()
    const hangsUp = nextItems.some(
      ({ type, functionCall }) => type === 'functionCall' && functionCall?.name === HANG_UP.name,
    )
    if (!text && !hangsUp) throw new Error('The model that plays the caller said nothing')
    return { text, hangsUp }
  }
}

/** The call as they hear it: without the tools, and with them as the one who writes. */
function heard(line: IBehaviorTestLine): IChatItem[] {
  if (line.who === 'tool') return []
  return line.who === 'bot'
    ? [human(line.text)]
    : [{ type: 'botMessage', botMessage: { text: line.text } }]
}

function human(text: string): IChatItem {
  return { type: 'humanMessage', humanMessage: { text } }
}
