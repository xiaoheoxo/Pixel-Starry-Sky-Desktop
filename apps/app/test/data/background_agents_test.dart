// 后台子智能体还在跑（docs/mobile-app.md §17）：列表状态、完成提醒等它们跑完、会话页那一条列出的是谁
import 'package:flutter_test/flutter_test.dart';
import 'package:pixelsky_app/data/background_agents.dart';
import 'package:pixelsky_app/data/notify.dart';
import 'package:pixelsky_app/data/tasks.dart';
import 'package:pixelsky_app/i18n/i18n.dart';
import 'package:pixelsky_app/protocol/json.dart';

SessionSummary s(String state, {int background = 0}) => SessionSummary({
  'record': {'id': 'a', 'projectId': 'p', 'lastOutcome': 'completed'},
  'state': state,
  if (background > 0) 'background': background,
});

void main() {
  setUp(() => language.value = AppLanguage.zh);

  test('一轮说完但后台还在跑：列表算在忙，写几个在跑', () {
    final st = sessionStatus(s('idle', background: 2))!;
    expect(st.text, '后台 2 个子智能体在跑');
    expect(st.pulse, isTrue);
    expect(s('idle', background: 2).busy, isTrue);
    expect(sessionStatus(s('idle')), isNull);
  });

  test('完成提醒等后台子智能体都跑完', () {
    List<String> done(SessionSummary a, SessionSummary b) =>
        notifyChanges([a], [b])[NotifyKind.completed]!.toList();
    expect(done(s('running'), s('idle', background: 2)), isEmpty);
    expect(done(s('idle', background: 2), s('idle', background: 1)), isEmpty);
    expect(done(s('idle', background: 1), s('idle')), ['a']);
    expect(done(s('running'), s('idle')), ['a']);
  });

  test('前台和已结束的任务也能查看，后台摘要只数正在后台运行的子智能体和编排', () {
    final list = agentTasks({
      'subagents': [
        {'id': 'x', 'label': '查规范', 'status': 'running', 'background': true},
        {'id': 'y', 'label': '前台的', 'status': 'running'},
        {'id': 'z', 'label': '跑完的', 'status': 'completed', 'background': true},
      ],
      'tasks': [
        {'id': 'x', 'kind': 'local_agent', 'description': '重复的'},
        {'id': 'w', 'kind': 'local_workflow', 'description': '编排'},
        {'id': 'b', 'kind': 'local_bash', 'description': '命令'},
      ],
    }, const []);
    expect(list.map((a) => a.label), ['查规范', '前台的', '编排', '跑完的']);
    final busy = list.where(
      (a) => a.background && a.state == AgentState.running,
    );
    expect(busy.map((a) => a.label), ['查规范', '编排']);
    expect(busy.last.workflow, isTrue);
    expect(agentTasks(null, const []), isEmpty);
  });

  test('进度条与追踪去重，失败、待处理优先，保留编排与旧版进度', () {
    final tasks = agentTasks(
      {
        'subagents': [
          {'id': 'ok', 'status': 'completed', 'message': '通过'},
          {
            'id': 'run',
            'status': 'running',
            'summary': '扫描中',
            'lastTool': 'Read',
          },
          {'id': 'ask', 'status': 'running', 'toolUseId': 'dispatch'},
          {'id': 'failed', 'label': '构建', 'status': 'failed', 'result': '缺少依赖'},
        ],
        'runs': {
          'agents': [
            {
              'id': 'ok',
              'state': 'completed',
              'result': '通过',
              'toolUseId': 'spawn',
            },
            {
              'id': 'failed',
              'label': '旧名字',
              'state': 'running',
              'prompt': '构建客户端',
            },
            {'id': 'stopped', 'state': 'interrupted'},
            {'id': 'error', 'state': 'error', 'result': '超时'},
          ],
          'workflows': [
            {'id': 'flow', 'name': '回归测试', 'status': 'running'},
          ],
        },
        'tasks': [
          {'id': 'run', 'kind': 'local_agent', 'description': '子任务'},
          {'id': 'flow', 'kind': 'local_workflow', 'message': '在测登录'},
          {'id': 'excluded', 'kind': 'local_bash'},
        ],
        'pending': [
          {'requestId': 'r', 'itemId': 'step'},
        ],
      },
      [
        Item({'id': 'spawn', 'kind': 'tool', 'tool': 'task'}),
        Item({'id': 'step', 'kind': 'command', 'subagentCall': 'dispatch'}),
      ],
    );
    expect(tasks.map((a) => a.id), [
      'failed',
      'error',
      'ask',
      'run',
      'flow',
      'stopped',
      'ok',
    ]);
    expect(tasks.first.label, '构建');
    expect(tasks.first.result, '缺少依赖');
    expect(tasks.first.task, '构建客户端');
    expect(tasks[1].result, '超时');
    expect(tasks[2].state, AgentState.waiting);
    expect(tasks[2].itemId, isNull); // 派发调用不在当前页
    expect(tasks[3].message, '扫描中');
    expect(tasks[3].label, '子任务');
    expect(tasks[4].workflow, isTrue);
    expect(tasks[4].message, '在测登录');
    expect(tasks.last.message, isNull);
    expect(tasks.last.itemId, 'spawn');
  });

  test('不从同名、排队、主会话审批、批量派发和已结束任务推断待处理', () {
    final tasks = agentTasks(
      {
        'subagents': [
          {'id': 'a', 'status': 'running', 'toolUseId': 'batch'},
          {'id': 'b', 'status': 'running', 'toolUseId': 'batch'},
          {
            'id': 'c',
            'status': 'running',
            'label': '等待审批',
            'toolUseId': 'main',
          },
          {'id': 'd', 'status': 'pendingInit'},
          {'id': 'e', 'status': 'needsInput'},
          {'id': 'f', 'status': 'completed', 'toolUseId': 'done'},
        ],
        'pending': [
          for (final id in ['step', 'main', 'done'])
            {'requestId': 'r-$id', 'itemId': id},
        ],
      },
      [
        Item({'id': 'step', 'kind': 'tool', 'subagentCall': 'batch'}),
        Item({'id': 'main', 'kind': 'command', 'description': '等待审批'}),
        Item({'id': 'done', 'kind': 'tool', 'tool': 'task'}),
      ],
    );
    expect(tasks.where((a) => a.state == AgentState.waiting).map((a) => a.id), [
      'e',
    ]);
    expect(tasks.singleWhere((a) => a.id == 'd').state, AgentState.queued);
    expect(tasks.singleWhere((a) => a.id == 'c').itemId, isNull);
    expect(tasks.last.state, AgentState.completed);
  });

  test('完成提示必须对应同一个子智能体和调用，隐藏的子工具不提供定位', () {
    final tasks = agentTasks(
      {
        'runs': {
          'agents': [
            {
              'id': 'b',
              'toolUseId': 'hidden',
              'state': 'failed',
              'result': '上次失败的原因',
            },
          ],
        },
        'subagents': [
          {'id': 'a', 'status': 'failed', 'toolUseId': 'hidden'},
          {
            'id': 'b',
            'status': 'failed',
            'toolUseId': 'again',
            'message': '旧版摘要',
          },
        ],
      },
      [
        Item({
          'id': 'hidden',
          'kind': 'tool',
          'tool': 'task',
          'subagent': 'nested',
        }),
        for (final id in ['a', 'b'])
          Item({
            'id': 'notice-$id',
            'kind': 'notice',
            'task': {
              'agentId': id,
              'kind': 'agent',
              'toolUseId': 'hidden',
              'status': 'failed',
              'summary': '网络超时',
            },
          }),
      ],
    );
    expect(tasks.first.itemId, 'notice-a');
    expect(tasks.first.result, '网络超时');
    expect(tasks.last.itemId, isNull);
    expect(tasks.last.result, isNull);
    expect(tasks.last.message, '旧版摘要');
  });
}
