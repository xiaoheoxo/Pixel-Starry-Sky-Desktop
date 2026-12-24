// 频道主输入框正对着哪个等你决定的成员（docs/ui/needs-answer-anywhere-mockup.html）：发出去就是回答它

/** 在等你决定的一张卡；id 带轮次，同一张卡下一轮再问算新的一件 */
export interface Waiting {
  id: string
  taskId: string
  assigneeId: string
  name: string
  question: string
}

export interface AnswerAim {
  /** 对着哪一件；null 是当普通消息发 */
  id: string | null
  /** 你自己换过来的：后来的不顶掉它 */
  picked: boolean
  /** 点过「当普通消息发」时在等的：不再自动对准 */
  skipped: readonly string[]
}

export const NO_AIM: AnswerAim = { id: null, picked: false, skipped: [] }

/**
 * 等你的事变了以后对着哪一件（ids 从新到旧）：没打字时对准最新的；打着字时不换也不新对准，
 * 不然写给大家的话会变成回答、写给甲的会发给乙。没变时返回原来那个对象
 */
export function settleAim(aim: AnswerAim, ids: readonly string[], typing: boolean): AnswerAim {
  const kept = !!aim.id && ids.includes(aim.id)
  if (typing) return kept || !aim.id ? aim : { ...aim, id: null, picked: false }
  if (kept && aim.picked) return aim
  const id = ids.find(x => !aim.skipped.includes(x)) ?? null
  return id === aim.id && !aim.picked ? aim : { ...aim, id, picked: false }
}
