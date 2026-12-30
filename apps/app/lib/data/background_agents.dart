// 只读并行任务（docs/mobile-app.md §17、§30）。以进度条为准，按 id 合并追踪和后台任务。
import '../protocol/json.dart';
import '../protocol/turn_fold.dart';

// 顺序也是面板优先级。pending / pendingInit 是排队，不能当成需要人处理。
enum AgentState {
  failed,
  waiting,
  running,
  queued,
  unknown,
  stopped,
  completed;

  bool get ended => this == completed || this == failed || this == stopped;
}

AgentState _state(String? status) => switch (status) {
  'failed' ||
  'error' ||
  'errored' ||
  'notFound' ||
  'not_found' => AgentState.failed,
  'needsInput' => AgentState.waiting,
  'running' ||
  'thinking' ||
  'inProgress' ||
  'start' ||
  'started' ||
  'async_launched' => AgentState.running,
  'queued' || 'pending' || 'pendingInit' || 'pending_init' => AgentState.queued,
  'done' || 'completed' || 'success' => AgentState.completed,
  'stopped' ||
  'killed' ||
  'cancelled' ||
  'skipped' ||
  'interrupted' ||
  'shutdown' => AgentState.stopped,
  _ => AgentState.unknown,
};

typedef BackgroundAgent = ({
  String id,
  String label,
  bool workflow,
  bool background,
  AgentState state,
  String? task,
  String? message,
  String? result,
  String? itemId,
});

String? _text(Object? value) {
  final text = str(value)?.trim();
  return text == null || text.isEmpty ? null : text;
}

Map<String, Json> _byId(Iterable<Json> rows) => {
  for (final row in rows) ?_text(row['id']): row,
};

bool _localTask(Json task) {
  final kind = str(task['kind']) ?? '';
  return kind.startsWith('local_agent') || kind.startsWith('local_workflow');
}

List<BackgroundAgent> agentTasks(Json? snapshot, List<Item> items) {
  if (snapshot == null) return const [];
  final agents = _byId(objList(snapshot['subagents']));
  final tasks = _byId(objList(snapshot['tasks']).where(_localTask));
  // Pixel 的 subagents 只含运行中的，结束状态和结果留在 runs。
  final runs = obj(snapshot['runs']);
  final traces = _byId(objList(runs['agents']));
  final workflows = _byId(objList(runs['workflows']));
  final ids = {
    ...agents.keys,
    ...tasks.keys,
    ...traces.keys,
    ...workflows.keys,
  };
  if (ids.isEmpty) return const [];

  final pending = {
    for (final request in objList(snapshot['pending']))
      if (_text(request['requestId']) != null) ?_text(request['itemId']),
  };
  final waiting = <String>{};
  final dispatches = <String>{};
  final notices = <String, Item>{};
  for (final item in items) {
    if (isSubagentCall(item)) dispatches.add(item.id);
    if (isTaskNotice(item)) {
      final task = obj(item['task']);
      final id = _text(task['agentId']);
      if (task['kind'] == 'agent' && id != null) notices[id] = item;
    }
    // 审批对应的是子智能体的工具条目。只有明确关联到派发调用才归到该任务。
    if (item.isToolLike && pending.contains(item.id)) {
      final call = isSubagentCall(item) ? item.id : _text(item['subagentCall']);
      if (call != null) waiting.add(call);
    }
  }

  String? callOf(String id) =>
      _text(agents[id]?['toolUseId']) ??
      _text(traces[id]?['toolUseId']) ??
      _text(workflows[id]?['toolUseId']);
  // 一次调用可能批量派出多个子智能体，只有调用 id 时不能猜其中哪个在等审批。
  final owners = <String, int>{};
  if (waiting.isNotEmpty) {
    for (final id in ids) {
      final call = callOf(id);
      if (call != null) owners[call] = (owners[call] ?? 0) + 1;
    }
  }
  final groups = {
    for (final state in AgentState.values) state: <BackgroundAgent>[],
  };
  for (final id in ids) {
    final a = agents[id], t = tasks[id], w = workflows[id];
    final call = callOf(id);
    // 同一个子智能体能再次派出。追踪先于进度条更新时，旧任务不可借用新一轮的结果。
    final traceCall = _text(traces[id]?['toolUseId']);
    final run = traceCall == null || traceCall == call ? traces[id] : null;
    final status =
        _text(a?['status']) ??
        _text(run?['state']) ??
        _text(w?['status']) ??
        (t != null ? 'running' : null);
    var state = _state(status);
    if (state == AgentState.running &&
        waiting.contains(call) &&
        owners[call] == 1) {
      state = AgentState.waiting;
    }
    final notice = notices[id];
    final info = obj(notice?['task']);
    final noticeCall = _text(info['toolUseId']);
    final matches =
        state.ended &&
        _state(str(info['status'])) == state &&
        (call == null || call == noticeCall);
    final result = state.ended
        ? _text(a?['result']) ??
              (_state(str(run?['state'])) == state
                  ? _text(run?['result'])
                  : null) ??
              (matches ? _text(info['summary']) : null)
        : null;
    final label =
        _text(a?['label']) ??
        _text(run?['label']) ??
        _text(w?['name']) ??
        _text(t?['description']) ??
        (id.length > 8 ? id.substring(0, 8) : id);
    final task =
        _text(a?['task']) ?? _text(run?['prompt']) ?? _text(w?['description']);
    final message =
        (state.ended && result == null ? _text(a?['message']) : null) ??
        _text(a?['summary']) ??
        _text(a?['message']) ??
        _text(t?['message']) ??
        _text(a?['lastTool']);
    groups[state]!.add((
      id: id,
      label: label,
      workflow:
          w != null || (str(t?['kind']) ?? '').startsWith('local_workflow'),
      background: a?['background'] == true || t != null,
      state: state,
      task: task == label || task == message || task == result ? null : task,
      message: message == result || message == label ? null : message,
      result: result,
      itemId: dispatches.contains(call)
          ? call
          : matches
          ? notice?.id
          : null,
    ));
  }
  return [for (final group in groups.values) ...group];
}
