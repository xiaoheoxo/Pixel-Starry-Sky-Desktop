// 频道工具 MCP 服务 pixelsky_channel（docs/ui/channels-collab-v2.md §1）：只挂给频道派活的本机会话，
// 让 AI 自己翻频道记录、读讨论串、在串里回复、提议派活，频道允许互相派活时直接交接。
// 实现在 core/channels/service.ts（toolRead 等），HTTP 部分和 pixelsky_threads 一样走 engine/local-mcp.ts，令牌决定调用方是哪个会话。
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import type { SessionRecord } from '@pixelsky/protocol'
import type { Channels } from '../core/channels/service'
import type { AgentTools } from '../../shared/types/channels'
import { FLOW_MAX_STEPS } from '../../shared/channels/flowEdit'
import { machineOf } from '../machines/identity'
import {
  READ_ONLY,
  integer,
  localMcpHttp,
  toolText as text,
  type LocalMcpEntry,
  type ToolArgs,
} from '../engine/local-mcp'

export const CHANNEL_SERVER_NAME = 'pixelsky_channel'

/** 发消息、派活的工具：不是只读，但只在频道里留记录，不用每次等用户批准 */
const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
/** 流程里交付、提问的工具：只在频道里记一笔、不碰工作区，标成只读，拟计划的会话在计划模式里也能直接用 */
const RECORD = { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false }

const taskId = { type: 'string', minLength: 1, description: 'assign_task 返回的任务 ID' }
const assignmentSchema = {
  type: 'object',
  properties: {
    member: { type: 'string', minLength: 1, description: 'AI 成员的名字' },
    request: { type: 'string', minLength: 1, description: '要他做什么，写清楚需要的背景' },
  },
  required: ['member', 'request'],
}

const flowDetails = {
  steps: {
    type: 'array',
    maxItems: FLOW_MAX_STEPS,
    description: '按执行顺序写步骤，依赖用从 1 开始的序号。使用模板时省略。',
    items: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '这一步做什么' },
        goal: { type: 'string', description: '一句话：这一步要交付什么（显示在计划卡片上）' },
        member: { type: 'string', description: '谁做（成员名字）' },
        deps: { type: 'array', items: { type: 'integer' }, description: '要先交付的步骤序号（从 1 数）' },
        kind: { type: 'string', enum: ['work', 'review', 'summary'] },
        role: { type: 'string', enum: ['research', 'brief', 'change'], description: '这一步的角色，可不填' },
        target: { type: 'integer', description: 'review：审第几步' },
        effort: {
          type: 'string',
          enum: ['low', 'medium', 'high', 'xhigh'],
          description: '这一步建议的推理强度',
        },
      },
      required: ['title', 'member'],
    },
  },
  brief: {
    type: 'object',
    description: '要点。goal 一句话目标；facts 用户已经说定的；open 开工前还要人定的',
    properties: {
      goal: { type: 'string' },
      facts: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            k: { type: 'string', description: '哪一项' },
            v: { type: 'string', description: '定了什么' },
            suggested: { type: 'boolean', description: '是你替用户定的' },
          },
          required: ['k', 'v'],
        },
      },
      open: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            q: { type: 'string', description: '要定什么（可以带上你建议的默认值）' },
            required: { type: 'boolean', description: '不定就不能开工' },
          },
          required: ['q'],
        },
      },
    },
  },
}

const LEAD_TOOLS = new Set([
  'get_quota',
  'draft_flow',
  'reassign_step',
  'assign_task',
  'send_message',
  'get_status',
  'read_conversation',
  'wait',
  'stop',
  'update_plan',
])

const TOOLS = [
  {
    name: 'channel_read',
    description:
      '读你所在协作频道主时间线的消息（从旧到新）：真人和 AI 成员的消息、任务卡（谁交给谁、标题、状态）、提议。AI 的长回复只给开头，全文用 thread_read 按 id 读。默认最近 20 条；给 before（某条消息的 id）往前翻。需要背景时按需读取。',
    inputSchema: {
      type: 'object',
      properties: {
        before: { type: 'string', description: '只读这条消息之前的，不填时读最新的' },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: '读几条，默认 20' },
      },
    },
    annotations: READ_ONLY,
  },
  {
    name: 'thread_read',
    description:
      '按 id 读消息全文、任务或讨论串。长回复用其 id 单独读，offset 续读。不填 id 读当前任务，流程任务附分工和进度。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '任务卡或消息的 id（channel_read 给出的），可不填' },
        offset: { type: 'integer', minimum: 0, description: '续读长消息正文，照上一段提示填，不和 replyOffset 一起用' },
        replyOffset: { type: 'integer', minimum: 0, description: '只续读串内回复，照上一页提示填，包括 0' },
      },
    },
    annotations: READ_ONLY,
  },
  {
    name: 'session_read',
    description:
      '只读地读取本频道关联对话的原文（用户消息、助手回复、命令及输出、工具调用、文件改动）。id 来自派活提示词里列出的频道关联对话。不给 turn 时读最后 count 轮（默认 3，最多 5）；给 turn 时从第 turn 轮起读 count 轮。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', minLength: 1, description: '关联对话的 sessionId' },
        turn: { type: 'integer', minimum: 0, description: '起始轮次编号，不填时读最后几轮' },
        count: { type: 'integer', minimum: 1, maximum: 5, description: '读几轮，默认 3，最多 5' },
      },
      required: ['id'],
    },
    annotations: READ_ONLY,
  },
  {
    name: 'channel_reply',
    description:
      '在你现在这项活的讨论串里写一句：进展、发现的问题、想让用户知道的事。只发在串里，不上主时间线、不派活、不 @ 人。最后的结果不用发，做完后会自动发回频道。',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string', minLength: 1, description: '要写的内容，支持 Markdown' } },
      required: ['text'],
    },
    annotations: WRITE,
  },
  {
    name: 'get_quota',
    description:
      '辅助查询。仅在需要额度信息时，由主 Agent 查看本频道成员的剩余额度、余额及共享关系。默认查全部，也可指定成员。只读，不启动成员任务，无需派活。相同账号只查一次。未知额度不代表零。',
    inputSchema: {
      type: 'object',
      properties: { member: { type: 'string', minLength: 1, description: '频道 AI 成员名（可选）' } },
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: 'draft_flow',
    description:
      '主 Agent 可直接在频道生成一张待确认的流程卡。适用于有依赖的多步任务、多人分工或用户要求统一确认。用 member_list 核对成员，每步写清交付目标。只创建草稿，用户点「开始运行」才执行，不要重复派活。',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', minLength: 1, description: '流程卡标题' },
        ...flowDetails,
        steps: { ...flowDetails.steps, minItems: 1 },
      },
      required: ['title', 'steps'],
    },
    annotations: WRITE,
  },
  {
    name: 'reassign_step',
    description:
      '按用户要求改派本频道流程中仍在排队的步骤，保留原卡和依赖。用 channel_read 查流程消息 id，thread_read 查看步骤和排队状态，序号从 1 开始。不指定成员时自动选择空闲成员。已经开工或需要用户确认时请用户在画布操作，切勿用 assign_task 重复派发。',
    inputSchema: {
      type: 'object',
      properties: {
        flow_id: { type: 'string', minLength: 1 },
        step: { type: 'integer', minimum: 1 },
        member: { type: 'string', description: '接手成员名称，省略时选择空闲成员' },
      },
      required: ['flow_id', 'step'],
    },
    annotations: WRITE,
  },
  {
    name: 'assign_task',
    description:
      '主 Agent 可异步派活给本频道的成员，已派出返回 task_id，待用户确认返回 proposal_id，尚未开工。可继续工作或结束本轮，不必轮询。审批、预算和工作目录限制照常生效。',
    inputSchema: assignmentSchema,
    annotations: WRITE,
  },
  {
    name: 'send_message',
    description: '主 Agent 给自己派出的任务补充信息。排队中会合并到要求，已开始则在当前轮结束后送达。',
    inputSchema: {
      type: 'object',
      properties: { task_id: taskId, text: { type: 'string', minLength: 1, maxLength: 2000 } },
      required: ['task_id', 'text'],
    },
    annotations: WRITE,
  },
  {
    name: 'get_status',
    description: '查看本轮需求下的派活状态，包括待确认和已拒绝的提议。可指定 task_id 或 proposal_id。',
    inputSchema: { type: 'object', properties: { task_id: taskId, proposal_id: { type: 'string', minLength: 1 } } },
    annotations: READ_ONLY,
  },
  {
    name: 'read_conversation',
    description:
      '主 Agent 读取派出的某项任务的会话记录，包括命令和改动。不给 turn 默认最近 3 轮，其他任务和私人对话不可见。',
    inputSchema: {
      type: 'object',
      properties: {
        task_id: taskId,
        turn: { type: 'integer', minimum: 1 },
        count: { type: 'integer', minimum: 1, maximum: 5 },
      },
      required: ['task_id'],
    },
    annotations: READ_ONLY,
  },
  {
    name: 'wait',
    description:
      '主 Agent 在 task_ids 中传入 task_id 或 proposal_id，等待任一项回传或审批决定。默认 10 秒，超时后可结束本轮等自动通知。同一目录被你占用时请先结束本轮。',
    inputSchema: {
      type: 'object',
      properties: {
        task_ids: {
          type: 'array',
          items: { type: 'string', minLength: 1, description: 'task_id 或 proposal_id' },
          minItems: 1,
          maxItems: 50,
        },
        timeout_seconds: { type: 'integer', minimum: 1, maximum: 20 },
      },
      required: ['task_ids'],
    },
    annotations: READ_ONLY,
  },
  {
    name: 'stop',
    description: '主 Agent 停止当前任务派出的一项成员任务，不撤销已完成的修改。',
    inputSchema: { type: 'object', properties: { task_id: taskId }, required: ['task_id'] },
    annotations: WRITE,
  },
  {
    name: 'update_plan',
    description:
      '主 Agent 可选。在当前任务卡展示或替换进度计划，传空数组清除。仅用于展示，不派活、不改变权限、不要求用户确认。',
    inputSchema: {
      type: 'object',
      properties: {
        steps: {
          type: 'array',
          maxItems: 50,
          items: {
            type: 'object',
            properties: {
              text: { type: 'string', minLength: 1, maxLength: 300 },
              status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] },
            },
            required: ['text', 'status'],
          },
        },
      },
      required: ['steps'],
    },
    annotations: WRITE,
  },
  {
    name: 'task_propose',
    description: '普通成员提议把一项活交给其他成员，等待用户确认。主 Agent 请使用 assign_task。',
    inputSchema: assignmentSchema,
    annotations: WRITE,
  },
  {
    name: 'task_handover',
    description:
      '直接把一部分活交给频道里的另一个 AI 成员（只有频道打开了「允许 AI 成员互相派活」才能用，否则用 task_propose）。次数算进频道的接力规则，超了会停下等用户放行。交给他后你可以接着做自己的部分。',
    inputSchema: assignmentSchema,
    annotations: WRITE,
  },
  {
    name: 'member_list',
    description:
      '看这个频道里有谁：名字、引擎、模型、强度、职责、权限、额度来源、共享账号和工作状态。给 member（成员名）时只看这一个，另外列出它能换的模型、能选的强度和它还在哪些频道里；改成员前先查。',
    inputSchema: {
      type: 'object',
      properties: { member: { type: 'string', description: 'AI 成员的名字，可不填' } },
    },
    annotations: READ_ONLY,
  },
  {
    name: 'member_update',
    description:
      '提议改某个 AI 成员（可以是你自己）的模型、强度或职责。不会马上生效：频道里出一张卡，用户点了才改，从它的下一项活起用；成员是全局的，在别的频道里也一起变。值先用 member_list 查能选的。写清 reason。发完继续你的活，不用等；结果会写在那张卡上，channel_read 看得到。',
    inputSchema: {
      type: 'object',
      properties: {
        member: { type: 'string', minLength: 1, description: 'AI 成员的名字' },
        model: { type: 'string', description: '换成哪个模型；空字符串是跟随默认（只有自有账号能用）' },
        effort: { type: 'string', description: '推理强度（如 low / medium / high / xhigh / max）；空字符串是跟随默认' },
        instructions: { type: 'string', description: '新的职责说明，整段替换；第一行写一句话概括' },
        reason: { type: 'string', minLength: 1, description: '为什么要改，用户在卡上看到' },
      },
      required: ['member', 'reason'],
    },
    annotations: RECORD,
  },
  {
    name: 'member_remove',
    description:
      '提议把某个 AI 成员移出这个频道（不删成员本身，以后还能加回来）。用户点了才移出：排队的活取消，在做的做完。不能移出你自己和用户。写清 reason。',
    inputSchema: {
      type: 'object',
      properties: {
        member: { type: 'string', minLength: 1, description: 'AI 成员的名字' },
        reason: { type: 'string', minLength: 1, description: '为什么要移出，用户在卡上看到' },
      },
      required: ['member', 'reason'],
    },
    annotations: RECORD,
  },
  {
    name: 'task_done',
    description:
      '流程里的一步确实做完了：交付这一步（摘要、改了哪些文件），流程才会往下走。审查步骤要写 verdict（pass 通过 / reject 打回）、打回时 issues 列出问题；让你拆流程的活：要先问用户就只交 questions（一次问完），否则按提示选 template（small / std / big）并填 research / changes / review 和 brief（不要写 steps）；只有不用模板时才交 steps。只有流程里的活能用，一轮只算第一次。',
    inputSchema: {
      type: 'object',
      properties: {
        headline: {
          type: 'string',
          description: '一句话（30 字以内）：给用户看的一句话结果，写在交付消息最前面；细节放 summary / points',
        },
        summary: {
          type: 'string',
          minLength: 1,
          description: '一两句话（80 字以内）：做了什么、结论是什么；细节放 points',
        },
        points: {
          type: 'array',
          items: { type: 'string' },
          description: '要点，一条一句短话（最多 3 条），可不填；类名、路径用反引号括起来',
        },
        title: { type: 'string', description: '拆流程时：给计划起的短名字（20 字以内），不要照抄需求原话' },
        files: { type: 'array', items: { type: 'string' }, description: '你改了哪些文件（相对路径），可不填' },
        open: {
          type: 'array',
          items: { type: 'string' },
          description: '还没做完、没验证到的，一条一项（最多 2 条），可不填；后面的步骤和汇总会看到',
        },
        decide: {
          type: 'array',
          items: { type: 'string' },
          description:
            '要用户拍板的事，一条一项（最多 6 条），可不填；格式：「问题？｜选项1（建议）｜选项2」（用 ｜ 分隔问题和 2–4 个按钮选项）',
        },
        verdict: { type: 'string', enum: ['pass', 'reject'], description: '审查步骤：通过或打回' },
        issues: { type: 'array', items: { type: 'string' }, description: '打回时的问题，一条一个，要具体到能照着改' },
        template: {
          type: 'string',
          enum: ['small', 'std', 'big'],
          description:
            '拆流程时优先选模板：small（简单直接改）、std（先调研再改，默认）、big（多方向并行调研再改）；填了它就不要写 steps',
        },
        research: {
          type: 'array',
          description: '拆流程选 std / big 时要调研什么；small 不写，std 只用第一项',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string', description: '这一步的短标题（12 字以内）' },
              goal: { type: 'string', description: '一句话：这一步要交付什么结论（显示在计划卡片上）' },
              member: { type: 'string', description: '谁做（成员名字）；留空表示你自己调研' },
            },
            required: ['title', 'goal'],
          },
        },
        changes: {
          type: 'array',
          description: '拆流程时谁改什么；并行的修改不要碰同一批文件',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string', description: '这一步的短标题（12 字以内）' },
              goal: { type: 'string', description: '一句话：这一步要交付什么（显示在计划卡片上）' },
              member: { type: 'string', description: '谁做（成员名字）；留空表示你自己做' },
            },
            required: ['title', 'goal'],
          },
        },
        review: {
          type: 'string',
          description: '拆流程时默认留空（不审查）；只有用户要求审查时填审修改的成员名字',
        },
        briefTitle: {
          type: 'string',
          description: 'big 模板有多个调研步时，写改动说明这一步的标题，可不填',
        },
        ...flowDetails,
        questions: {
          type: 'array',
          description: '拆流程时先问用户（不写 template / steps）：一次问完，最多 6 个',
          items: {
            type: 'object',
            properties: {
              q: { type: 'string', description: '要用户定什么' },
              options: { type: 'array', items: { type: 'string' }, description: '2–4 个简短选项，可不填' },
            },
            required: ['q'],
          },
        },
      },
      required: ['summary'],
    },
    annotations: RECORD,
  },
  {
    name: 'member_ask',
    description:
      '流程里需要别的成员提供东西（它做的那一步的细节、一个决定）时问它，不用用户批准。问完结束这一轮，回答来了会作为新消息发给你；对方正在做时等它这一轮做完再答。次数算进频道的接力规则。',
    inputSchema: {
      type: 'object',
      properties: {
        member: { type: 'string', minLength: 1, description: 'AI 成员的名字' },
        question: { type: 'string', minLength: 1, description: '要问什么，写清楚背景' },
      },
      required: ['member', 'question'],
    },
    annotations: RECORD,
  },
  {
    name: 'user_ask',
    description: '主 Agent 或流程步骤可向用户提问，问题显示在任务卡上。结束本轮后，用户的回答会作为新消息发给你。',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string', minLength: 1, description: '要问什么；能给选项或建议值就给' },
      },
      required: ['question'],
    },
    annotations: RECORD,
  },
  {
    name: 'attachment_read',
    description:
      '读频道里的图片和文件附件：不给 id 时读你现在这项活带的（包括你收到的要求和原始需求里的）；给 id 读那条消息或任务卡的。要看图一律用它，不要开电脑控制、截屏或打开窗口去看。',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: '消息或任务卡的 id（channel_read 给出的），可不填' } },
    },
    annotations: READ_ONLY,
  },
  {
    name: 'schedule_wakeup',
    description:
      '过一会儿或定期回来看这件事（等 CI、等部署、每天检查一次）：到点会在这件事上开一张唤醒卡叫你自己，带上你写的指令和这件事现在的情况。只能在你正在做的这项活里用；after_minutes 和 every 二选一，定期检查要写 time（HH:MM，每小时只看分钟）和 until_days（默认 7，最多 30）。这件事上你最多同时挂 3 条、一共 10 条。被叫醒后查完没什么要说的，只回复 [silent]。',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', minLength: 1, description: '到时候要做什么（唤醒指令），写清楚要查什么' },
        after_minutes: { type: 'integer', minimum: 1, maximum: 43200, description: '多少分钟后叫你（只一次）' },
        every: { type: 'string', enum: ['hourly', 'daily', 'weekdays'], description: '定期检查：每小时、每天、工作日' },
        time: { type: 'string', description: '定期检查的钟点，HH:MM（本机时间）' },
        until_days: { type: 'integer', minimum: 1, maximum: 30, description: '定期检查几天后结束，默认 7' },
      },
      required: ['text'],
    },
    annotations: RECORD,
  },
].map(tool => ({
  ...tool,
  annotations: { title: tool.name, ...tool.annotations },
  // Claude 默认把 MCP 工具藏在 ToolSearch 后面，模型会以为没有 task_done（已对 2.1.319 实测）
  _meta: { 'anthropic/alwaysLoad': true },
}))

// 拟计划和执行共用 task_done。执行者无需接收整份模板和步骤定义，summary 两边都要。
const STEP_FIELDS = new Set(['headline', 'points', 'files', 'open', 'decide', 'verdict', 'issues'])

const INSTRUCTIONS =
  '按需用 channel_read、thread_read 查阅讨论，member_list 查看成员和职责。主 Agent 依用户要求选择协作方式。问答直接回复，能独立完成的工作自行处理。需要分步骤协作或统一确认时，用 draft_flow 提交一张流程草稿，等用户开始。独立委派用 assign_task，待批准时还未开工，结果自动回传。普通成员用 task_propose 提议。只有显式流程使用 task_done 和 member_ask。图片和文件用 attachment_read。'

const str = (args: ToolArgs, key: string, required = false): string | undefined => {
  const value = args[key]
  if (value === undefined || value === null || value === '') {
    if (required) throw new Error(`缺少参数 ${key}（字符串）`)
    return undefined
  }
  if (typeof value !== 'string') throw new Error(`参数 ${key} 必须是字符串`)
  return value
}

/** 可选的字符串参数：空字符串照样返回（member_update 里表示跟随默认） */
const optional = (args: ToolArgs, key: string): string | undefined => {
  const value = args[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw new Error(`参数 ${key} 必须是字符串`)
  return value
}

function mcpServer(channels: () => Channels | null, sessionId: string): Server {
  const server = new Server(
    { name: CHANNEL_SERVER_NAME, version: '1.0.0' },
    { capabilities: { tools: {} }, instructions: INSTRUCTIONS },
  )
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const scope = channels()?.toolScope(sessionId)
    if (!scope) return { tools: [] }
    const tools = TOOLS.filter(({ name }) => {
      if (scope === 'shared') return true
      if (LEAD_TOOLS.has(name)) return scope === 'lead'
      if (name === 'task_done') return scope === 'flow' || scope === 'plan'
      if (name === 'member_ask') return scope === 'flow'
      if (name === 'user_ask') return scope === 'flow' || scope === 'lead'
      if (name === 'schedule_wakeup') return scope !== 'flow' && scope !== 'plan'
      if (name === 'task_handover' || name === 'task_propose') return scope === 'member'
      return true
    })
    if (scope !== 'flow' && scope !== 'plan') return { tools }
    const executing = scope === 'flow'
    return {
      tools: tools.map(tool => {
        if (tool.name !== 'task_done') return tool
        const properties = Object.fromEntries(
          Object.entries(tool.inputSchema.properties).filter(
            ([key]) => key === 'summary' || STEP_FIELDS.has(key) === executing,
          ),
        )
        return {
          ...tool,
          description: executing
            ? '完成后交付当前步骤。审查须给 verdict，打回须列出 issues。每轮只记第一次交付。'
            : '提交计划。先确认需求时只交 summary 和 questions。否则用模板或 steps，附上 brief。',
          inputSchema: { ...tool.inputSchema, properties },
        }
      }),
    }
  })
  server.setRequestHandler(CallToolRequestSchema, async (request, { signal }) => {
    try {
      const c = channels()
      if (!c) return text('频道还没有就绪，稍后再试。', true)
      const args = (request.params.arguments ?? {}) as ToolArgs
      switch (request.params.name) {
        case 'channel_read':
          return text(c.toolRead(sessionId, { before: str(args, 'before'), limit: integer(args, 'limit') }))
        case 'thread_read':
          return text(c.toolThread(sessionId, str(args, 'id'), integer(args, 'offset'), integer(args, 'replyOffset')))
        case 'session_read':
          return text(
            await c.toolSessionRead(sessionId, str(args, 'id', true)!, {
              turn: integer(args, 'turn'),
              count: integer(args, 'count'),
            }),
          )
        case 'channel_reply':
          return text(await c.toolReply(sessionId, str(args, 'text', true)!))
        case 'get_quota':
          return text(await c.toolQuota(sessionId, str(args, 'member')))
        case 'draft_flow':
          return text(await c.toolDraftFlow(sessionId, str(args, 'title', true)!, args.steps, args.brief))
        case 'reassign_step':
          return text(await c.toolReassignStep(sessionId, str(args, 'flow_id', true)!, args.step, str(args, 'member')))
        case 'assign_task':
          return text(await c.toolPropose(sessionId, str(args, 'member', true)!, str(args, 'request', true)!, true))
        case 'send_message':
          return text(await c.toolSendMessage(sessionId, str(args, 'task_id', true)!, str(args, 'text', true)!))
        case 'get_status':
          return text(c.toolStatus(sessionId, str(args, 'task_id') ?? str(args, 'proposal_id')))
        case 'read_conversation':
          return text(
            await c.toolConversation(
              sessionId,
              str(args, 'task_id', true)!,
              integer(args, 'turn'),
              integer(args, 'count'),
            ),
          )
        case 'wait':
          return text(await c.toolWait(sessionId, args.task_ids, integer(args, 'timeout_seconds'), signal))
        case 'stop':
          return text(await c.toolStop(sessionId, str(args, 'task_id', true)!))
        case 'update_plan':
          return text(c.toolUpdatePlan(sessionId, args.steps))
        case 'task_propose':
          return text(await c.toolPropose(sessionId, str(args, 'member', true)!, str(args, 'request', true)!))
        case 'task_handover':
          return text(await c.toolHandover(sessionId, str(args, 'member', true)!, str(args, 'request', true)!))
        case 'task_done':
          return text(c.toolDone(sessionId, args))
        case 'member_list':
          return text(await c.toolMembers(sessionId, str(args, 'member')))
        case 'member_update':
          return text(
            await c.toolMemberUpdate(sessionId, str(args, 'member', true)!, {
              model: optional(args, 'model'),
              effort: optional(args, 'effort'),
              instructions: optional(args, 'instructions'),
              reason: str(args, 'reason', true)!,
            }),
          )
        case 'member_remove':
          return text(await c.toolMemberRemove(sessionId, str(args, 'member', true)!, str(args, 'reason', true)))
        case 'member_ask':
          return text(await c.toolAsk(sessionId, str(args, 'member', true)!, str(args, 'question', true)!))
        case 'user_ask':
          return text(await c.toolUserAsk(sessionId, str(args, 'question', true)!))
        case 'schedule_wakeup':
          // 其余参数的形状由 Channels.toolWakeup 校验
          return text(c.toolWakeup(sessionId, { ...args, text: str(args, 'text', true) }))
        case 'attachment_read': {
          const read = await c.toolAttachments(sessionId, str(args, 'id'))
          return {
            content: [
              { type: 'text' as const, text: read.text },
              ...read.images.map(i => ({ type: 'image' as const, data: i.dataBase64, mimeType: i.mediaType })),
            ],
          }
        }
        default:
          return text(`没有这个工具：${request.params.name}`, true)
      }
    } catch (error) {
      return text(error instanceof Error ? error.message : String(error), true)
    }
  })
  return server
}

export interface ChannelToolsServer {
  /** 本机的频道会话：成员的扩展设置（跟随全局时 tools 为 null）和频道工具的地址、令牌；不是频道会话时 null */
  forSession(
    record: SessionRecord,
  ): Promise<{ tools: AgentTools | null; entry: LocalMcpEntry | null; isolated?: boolean } | null>
  /** 频道派活的会话（任何机器上的）：会话自己的「做完自动检查」不重复跑，由频道写在任务卡上 */
  ownsSession(sessionId: string): boolean
  close(): void
}

export function channelToolsServer(channels: () => Channels | null): ChannelToolsServer {
  const http = localMcpHttp(sessionId => mcpServer(channels, sessionId))
  return {
    async forSession(record) {
      if (machineOf(record.id) !== 'local') return null
      const member = channels()?.sessionMember(record.id)
      if (!member) return null
      // 队友派来的活：不挂频道工具（团队频道没有），也不带我的扩展和 MCP（docs/multica-learn.md §11.4）
      if (member.isolated) return { tools: member.tools, entry: null, isolated: true }
      // /回顾 只用会话查询工具，不挂频道派活、改成员或回复工具。
      if (member.review) return { tools: member.tools, entry: null }
      return { tools: member.tools, entry: await http.entry(record.id) }
    },
    ownsSession: sessionId => channels()?.ownsSession(sessionId) ?? false,
    close: () => http.close(),
  }
}
