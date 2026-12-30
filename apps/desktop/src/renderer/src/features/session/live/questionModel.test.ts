import shared from '../../../../../../../../apps/app/test/fixtures/protocol_questions.json'
import { describe, expect, it } from 'vitest'
import {
  EMPTY_DRAFT,
  canWriteIn,
  displayLabel,
  draftAnswer,
  pagedAnswers,
  isRecommended,
  pickOption,
  type QuestionDraft,
  recommendedAnswers,
  toggleOther,
} from './questionModel'

const q = (question: string, labels: string[], multiSelect = false) => ({
  question,
  header: '',
  multiSelect,
  options: labels.map(label => ({ label, description: '' })),
})

it.each(shared.cases)('共用答题样例 %#', ({ question, draft, answer, recommended }) => {
  expect(draftAnswer(question, draft)).toBe(answer)
  expect(recommendedAnswers([question])).toEqual(recommended)
})
describe('提问卡片的推荐项', () => {
  it('认中英文和全角半角括号，显示时去掉记号', () => {
    expect(isRecommended('7 天（推荐）')).toBe(true)
    expect(isRecommended('Keep it (Recommended)')).toBe(true)
    expect(isRecommended('30 天')).toBe(false)
    expect(displayLabel('7 天（推荐）')).toBe('7 天')
    expect(displayLabel('Keep it (Recommended)')).toBe('Keep it')
  })

  it('每题都有推荐才给答案；多选题选全部推荐项，单选只取第一个', () => {
    expect(
      recommendedAnswers([
        q('多久', ['7 天（推荐）', '30 天']),
        q('提示', ['一行字 (推荐)', '小圆点（推荐）', '不提示'], true),
      ]),
    ).toEqual({ 多久: '7 天（推荐）', 提示: '一行字 (推荐), 小圆点（推荐）' })
    expect(recommendedAnswers([q('多久', ['7 天（推荐）']), q('提示', ['一行字', '小圆点'])])).toBeNull()
    expect(recommendedAnswers([])).toBeNull()
  })
})

describe('提问卡片的「其他」自己输入', () => {
  const single = { ...q('部署方式？', ['给你 SSH 访问', '我自己执行']), allowOther: true }
  const multi = { ...q('要哪些？', ['日志', '托盘'], true), allowOther: true }

  it('单选：选「其他」清掉选项，再选选项又取消「其他」；填了内容才算答完', () => {
    let d = pickOption(single, EMPTY_DRAFT, '我自己执行')
    expect(draftAnswer(single, d)).toBe('我自己执行')
    d = toggleOther(single, d)
    expect(d).toMatchObject({ picks: [], other: true })
    expect(draftAnswer(single, d)).toBeNull()
    d = { ...d, text: '  先发我脚本看看  ' }
    expect(draftAnswer(single, d)).toBe('先发我脚本看看')
    d = pickOption(single, d, '给你 SSH 访问')
    expect(d.other).toBe(false)
    expect(draftAnswer(single, d)).toBe('给你 SSH 访问')
  })

  it('多选：「其他」和勾选的选项一起提交，用「, 」连起来；收起「其他」后输入不算', () => {
    let d = pickOption(multi, EMPTY_DRAFT, '日志')
    d = { ...toggleOther(multi, d), text: '设置同步' }
    expect(draftAnswer(multi, d)).toBe('日志, 设置同步')
    d = toggleOther(multi, d)
    expect(draftAnswer(multi, d)).toBe('日志')
  })

  it('没有选项的题直接输入；没答的题交给 AI 时写跳过', () => {
    const open = q('还有什么要求？', [])
    expect(canWriteIn(open)).toBe(true)
    expect(canWriteIn(q('二选一', ['a', 'b']))).toBe(false)
    const skip = '（跳过）'
    expect(
      pagedAnswers([single, open], { [single.question]: pickOption(single, EMPTY_DRAFT, '我自己执行') }, skip),
    ).toEqual({
      [single.question]: '我自己执行',
      [open.question]: skip,
    })
    expect(
      pagedAnswers(
        [single, open],
        {
          [single.question]: pickOption(single, EMPTY_DRAFT, '我自己执行'),
          [open.question]: { ...EMPTY_DRAFT, text: '没有' },
        },
        skip,
      ),
    ).toEqual({ [single.question]: '我自己执行', [open.question]: '没有' })
  })

  it('跳过会覆盖已选和已填的草稿，返回后只提交重新输入的内容', () => {
    const open = q('要求', [])
    const questions = [single, open]
    const drafts: Record<string, QuestionDraft | null> = {
      [single.question]: pickOption(single, EMPTY_DRAFT, '我自己执行'),
      [open.question]: { ...EMPTY_DRAFT, text: '草稿' },
    }
    drafts[single.question] = null
    expect(pagedAnswers(questions, drafts, '跳过')).toEqual({ [single.question]: '跳过', 要求: '草稿' })
    drafts[open.question] = null
    expect(pagedAnswers(questions, drafts, '跳过')).toBeNull()
    drafts[open.question] = { ...EMPTY_DRAFT, text: '新答案' }
    expect(pagedAnswers(questions, drafts, '跳过')).toEqual({ [single.question]: '跳过', 要求: '新答案' })
  })

  it('一题都没答：null，等于不回答', () => {
    const open = q('还有什么要求？', [])
    expect(pagedAnswers([single, open], {}, '（跳过）')).toBeNull()
    expect(pagedAnswers([single], { [single.question]: toggleOther(single, EMPTY_DRAFT) }, '（跳过）')).toBeNull()
  })
})
