// 手机看频道（第三批 C5，docs/mobile-app.md §15.6）：网关的 channels（列表、成员）、channelMessages（时间线分页）、
// channelImage（一张图）；电脑推 channels:changed（{kind: 'channels'}，重取列表）和 channels:message
// （{kind: 'channelMessage', channelId, message}，开着的那个频道的新消息、任务卡状态变化，按 id 替换）。
// 本机频道能操作（docs/ui/im-channel-ease.md §2 C）：channelPost 发言、channelFlow 提案和流程卡、channelTask 停 / 重试，
// 任务卡等你确认的照会话审批用 engine:answer；channelNeeds 是「需要你」，后台时新来的发通知。
import 'dart:async';

import 'package:flutter/foundation.dart';

import '../connection/connections.dart';
import '../connection/desktop_link.dart';
import '../i18n/i18n.dart';
import '../protocol/json.dart';
import 'retry.dart' show uuid;

/// 频道成员（人或 AI）
extension type ChannelMember(Json json) implements Json {
  String get id => str(json['id']) ?? '';
  String get name => str(json['name']) ?? '';
  bool get agent => json['kind'] == 'agent';
  bool get you => json['you'] == true;
  String? get engine => str(json['engine']);

  /// 头像底色（#RRGGBB）；没有时按引擎 / 名字配
  String? get color => str(json['color']);

  /// 头像上的字；没有时取名字第一个字
  String get initial {
    final t = str(json['text']);
    if (t != null && t.isNotEmpty) return t;
    final n = name.trim();
    return n.isEmpty ? '?' : String.fromCharCode(n.runes.first);
  }
}

/// 列表上的一个频道
extension type ChannelSummary(Json json) implements Json {
  String get id => str(json['id']) ?? '';
  String get name => str(json['name']) ?? '';
  int get unread => (json['unread'] as num?)?.toInt() ?? 0;
  bool get mentioned => json['mentioned'] == true;
  bool get archived => json['archived'] == true;
  num get lastAt => (json['lastAt'] as num?) ?? 0;
  List<String> get memberIds => [
    for (final m in (json['memberIds'] as List? ?? const []))
      if (m is String) m,
  ];

  /// local（本机 AI 协作）/ team（团队频道，§16.2）；旧电脑不给，当本机
  bool get team => json['scope'] == 'team';
  String? get teamId => str(json['teamId']);
  String? get lastAuthor => str(obj(json['last'])['authorId']);
  String? get lastText => str(obj(json['last'])['text']);
}

/// 时间线上的一条：message（消息）/ task（任务卡）/ event（谁加入了之类）
extension type ChannelEntry(Json json) implements Json {
  String get id => str(json['id']) ?? '';
  String get kind => str(json['kind']) ?? 'message';
  num get at => (json['at'] as num?) ?? 0;
  String get authorId => str(json['authorId']) ?? '';
  String get text => str(json['text']) ?? '';
  bool get markdown => json['format'] == 'markdown';
  int get images => (json['images'] as num?)?.toInt() ?? 0;
  List<String> get files => [
    for (final f in (json['files'] as List? ?? const []))
      if (f is String) f,
  ];
  // 任务卡
  String get assigneeId => str(json['assigneeId']) ?? '';
  String get title => str(json['title']) ?? '';

  /// queued / approval / running / waiting / done / failed / stopped
  String get status => str(json['status']) ?? 'queued';
  String? get sessionId => str(json['sessionId']);
  String? get summary => str(json['summary']);
  String? get error => str(json['error']);

  /// 团队卡（§16.2）：失败原因代码、跑过几次、等同意时我能不能点
  String? get reason => str(json['reason']);
  int get runs => (json['runs'] as num?)?.toInt() ?? 0;
  bool get canApprove => json['canApprove'] == true;
  ({int added, int removed})? get diff {
    final d = objOrNull(json['diff']);
    if (d == null) return null;
    return (
      added: (d['added'] as num?)?.toInt() ?? 0,
      removed: (d['removed'] as num?)?.toInt() ?? 0,
    );
  }

  // 本机任务卡（im-channel-ease §2 C）：等你确认的那一项、同时等几项、接力被拦下、是不是流程里的一步
  Json? get request => objOrNull(json['request']);
  int get waitingCount => (json['waitingCount'] as num?)?.toInt() ?? 0;
  bool get held => json['held'] == true;
  bool get flowStep => json['flowStep'] == true;

  // 流程卡（kind 是 flow）：status 是 planning / draft / running / paused / done / stopped
  String? get plannerId => str(json['plannerId']);
  String? get pauseReason => str(objOrNull(json['paused'])?['reason']);
  String? get pauseStepId => str(objOrNull(json['paused'])?['stepId']);
  String? get pauseLimit => str(objOrNull(json['paused'])?['limit']);

  /// 拟计划那一轮没做完就关了：错误原文（可能是空串）；没失败时 null
  String? get planFailed =>
      json['planFailed'] is String ? json['planFailed'] as String : null;

  /// 汇合在副本里做的：pending / merged / conflict / failed；没有副本时 null
  String? get landStatus => str(objOrNull(json['land'])?['status']);
  String get landBranch => str(objOrNull(json['land'])?['branch']) ?? '';
  String? get landError => str(objOrNull(json['land'])?['error']);
  List<String> get landFiles => [
    for (final x in (objOrNull(json['land'])?['files'] as List? ?? const []))
      if (x is String) x,
  ];

  /// 做完了、改动还在副本里没合回主目录：能点「合并回主目录」
  bool get canLand =>
      status == 'done' && landStatus != null && landStatus != 'merged';
  List<FlowStepEntry> get steps => [
    for (final s in objList(json['steps'])) FlowStepEntry(s),
  ];
  List<FlowQuestion> get questions => [
    for (final q in objList(json['questions'])) FlowQuestion(q),
  ];

  // 事件
  String get event => str(json['event']) ?? '';
  String get actorId => str(json['actorId']) ?? '';
  String? get targetId => str(json['targetId']);
  String? get value => str(json['value']);
}

/// 流程卡里的一步
extension type FlowStepEntry(Json json) implements Json {
  String get id => str(json['id']) ?? '';
  String get title => str(json['title']) ?? '';
  String get memberId => str(json['memberId']) ?? '';

  /// work / review / summary；review 审 target 那一步
  String get kind => str(json['kind']) ?? 'work';
  String? get target => str(json['target']);

  /// pending / running / asking / gated / delivered / failed / stopped
  String get status => str(json['status']) ?? 'pending';
  bool get gate => json['gate'] == true;

  /// 这一步在问你、还没回答的问题
  String? get question => str(json['question']);

  /// 交付了等你确认时：交付的说明
  String? get summary => str(json['summary']);
}

/// 拟计划的成员开工前问你的一个问题
extension type FlowQuestion(Json json) implements Json {
  String get q => str(json['q']) ?? '';
  List<String> get options => [
    for (final o in (json['options'] as List? ?? const []))
      if (o is String) o,
  ];
  String? get answer => str(json['answer']);
}

/// 流程卡上现在能点的（同电脑流程卡）：草稿有没答的问题先答，答完能开工 / 放弃；停下了继续 / 停止；
/// 进行中能暂停、停止；做完了改动还在副本里能合并回主目录。交付了等你确认的通过 / 打回、在问你的回答按步骤给，
/// 草稿里换执行人、审核人在步骤上点（见 _FlowCard）；改标题、加删步骤、换人拟计划到电脑上
enum FlowButton { answers, start, discard, resume, pause, stop, land }

List<FlowButton> flowButtons(ChannelEntry f) {
  if (f.kind != 'flow') return const [];
  final unanswered = f.questions.any((q) => q.answer == null);
  return switch (f.status) {
    'draft' when f.planFailed != null => const [],
    'draft' when unanswered => const [FlowButton.answers, FlowButton.discard],
    'draft' when f.steps.isNotEmpty => const [
      FlowButton.start,
      FlowButton.discard,
    ],
    'draft' => const [FlowButton.discard],
    'paused' => const [FlowButton.resume, FlowButton.stop],
    'running' => const [FlowButton.pause, FlowButton.stop],
    'done' when f.canLand => const [FlowButton.land],
    _ => const [],
  };
}

/// 流程停下的原因（同电脑 channels.flow.pause.*）
String flowPauseText(String? reason, String? limit) => switch (reason) {
  'failed' => L('有一步失败了', 'A step failed'),
  'no-delivery' => L('有一步做完了但没交付', 'A step finished without delivering'),
  'reject-limit' => L('打回次数到了上限', 'Too many rejections'),
  'ask-timeout' => L('等回答超时', 'Timed out waiting for an answer'),
  'limit' => switch (limit) {
    'rounds' => L('到了轮数上限', 'Reached the round limit'),
    'cost' => L('到了花费上限', 'Reached the cost limit'),
    _ => L('到了时长上限', 'Reached the time limit'),
  },
  'dirty' => L('主目录有没提交的改动', 'The main folder has uncommitted changes'),
  _ => L('停下了', 'Paused'),
};

/// 流程卡状态的字
String flowStatusText(String status) => switch (status) {
  'planning' => L('拟计划中', 'Planning'),
  'draft' => L('等你开工', 'Ready to start'),
  'running' => L('进行中', 'Running'),
  'paused' => L('停下了', 'Paused'),
  'done' => L('完成', 'Done'),
  _ => L('已停止', 'Stopped'),
};

/// 任务卡上手机能点的：在做 / 等你时停止，排队时取消，接力被拦下时继续，失败 / 停了重试（流程里的一步由流程卡继续）
List<String> taskButtons(ChannelEntry t) {
  if (t.kind != 'task') return const [];
  return switch (t.status) {
    'running' || 'waiting' => const ['stop'],
    'queued' when t.held => const ['continue', 'cancel'],
    'queued' => const ['cancel'],
    'failed' || 'stopped' when !t.flowStep => const ['retry'],
    _ => const [],
  };
}

/// 输入框里正在打的 @：光标前最后一个 @ 到光标之间没有空白时，返回 @ 的位置和已打的字
({int at, String query})? mentionQuery(String text, int cursor) {
  if (cursor < 0 || cursor > text.length) return null;
  final before = text.substring(0, cursor);
  final at = before.lastIndexOf('@');
  if (at < 0) return null;
  final query = before.substring(at + 1);
  if (RegExp(r'\s').hasMatch(query)) return null;
  // @ 前面是字母数字时是邮箱之类，不弹
  if (at > 0 && RegExp(r'[A-Za-z0-9]').hasMatch(before[at - 1])) return null;
  return (at: at, query: query);
}

/// 能 @ 的成员：这个频道里的 AI 成员，名字包含已打的字（不分大小写）
List<ChannelMember> mentionCandidates(
  Iterable<String> memberIds,
  Map<String, ChannelMember> members,
  String query,
) {
  final q = query.toLowerCase();
  return [
    for (final id in memberIds)
      if (members[id] case final m?
          when m.agent && m.name.toLowerCase().contains(q))
        m,
  ];
}

/// 选了成员：把正在打的 @… 换成「@名字 」，返回新文字和光标位置
({String text, int cursor}) insertMention(
  String text,
  int at,
  int cursor,
  String name,
) {
  final insert = '@$name ';
  return (
    text: text.substring(0, at) + insert + text.substring(cursor),
    cursor: at + insert.length,
  );
}

/// 「需要你」一条（channelNeeds）：通知用
extension type ChannelNeed(Json json) implements Json {
  String get key => str(json['key']) ?? '';
  String get sig => str(json['sig']) ?? '';
  String get kind => str(json['kind']) ?? '';
  String get channelId => str(json['channelId']) ?? '';
}

/// 后台时要提醒的「需要你」：拟好的计划、停下 / 等你确认的流程、被拦下的接力、失败、要你决定的、提议；
/// 审批不在这里（成员会话的「等你处理」已经提醒）。刚连上（prev 为 null）不算
const channelAlertKinds = {'flow', 'held', 'failed', 'decision', 'proposal'};

List<ChannelNeed> channelAlerts(
  List<ChannelNeed>? prev,
  List<ChannelNeed> next,
) {
  if (prev == null) return const [];
  final before = {for (final n in prev) '${n.key}/${n.sig}'};
  return [
    for (final n in next)
      if (channelAlertKinds.contains(n.kind) &&
          !before.contains('${n.key}/${n.sig}'))
        n,
  ];
}

/// 失败原因代码 → 一句话（同电脑 run.reason.*；认不出的不写，留错误原文）
String? reasonText(String? reason) => switch (reason) {
  'machine_offline' => L('主人的电脑离线', "The owner's computer is offline"),
  'queue_expired' => L('排队太久，已过期', 'Waited too long in the queue'),
  'session_gone' => L('会话没了', 'The conversation is gone'),
  'not_deployed' => L('云端还没开这个功能', 'Not available on the cloud yet'),
  'not_allowed' => L('主人改了派活规则', 'The owner changed who can assign'),
  'requester_left' => L('派活的人已离开团队', 'The requester left the team'),
  'project_blocked' => L('这个项目不接队友的活', 'This project is closed to teammates'),
  'engine.auth' => L('引擎没登录', 'The engine is signed out'),
  'engine.quota' => L('额度用完了', 'Out of quota'),
  'engine.model' => L('模型用不了', 'The model is unavailable'),
  'engine.busy' => L('引擎太忙', 'The engine is busy'),
  'engine.context' => L('上下文太长', 'The context is too long'),
  _ => null,
};

/// 频道分组（§16.2）：本机频道一组，每个团队一组（团队名从电脑给的 teams 里取）
List<({String? teamId, String title, List<ChannelSummary> channels})>
channelGroups(List<ChannelSummary> list, Map<String, String> teams) {
  final local = [
    for (final c in list)
      if (!c.team) c,
  ];
  final byTeam = <String, List<ChannelSummary>>{};
  for (final c in list) {
    if (c.team) (byTeam[c.teamId ?? ''] ??= []).add(c);
  }
  return [
    if (local.isNotEmpty)
      (teamId: null, title: L('本机频道', 'On this computer'), channels: local),
    for (final e in byTeam.entries)
      (
        teamId: e.key,
        title: teams[e.key] ?? L('团队', 'Team'),
        channels: e.value,
      ),
  ];
}

/// 频道列表：没归档的按最后一条时间排，归档的放后面
List<ChannelSummary> sortChannels(List<ChannelSummary> list) =>
    [...list]..sort((a, b) {
      if (a.archived != b.archived) return a.archived ? 1 : -1;
      return b.lastAt.compareTo(a.lastAt);
    });

/// 新到的一条并进时间线：同 id 的原地换掉（任务卡状态变了），新的按时间插进去
List<ChannelEntry> mergeEntry(List<ChannelEntry> list, ChannelEntry e) {
  final i = list.indexWhere((x) => x.id == e.id);
  if (i >= 0) return [...list]..[i] = e;
  final out = [...list, e];
  if (list.isNotEmpty && e.at < list.last.at) {
    out.sort((a, b) => a.at.compareTo(b.at));
  }
  return out;
}

/// 一台电脑的频道列表和成员；连上时取，电脑说变了就重取
class ChannelList extends ChangeNotifier {
  ChannelList(this._connections, this.deviceId) {
    _connections.addListener(_check);
    _events = _connections.events.listen((e) {
      if (e.deviceId != deviceId || e.channel != 'channels:changed') return;
      if (objOrNull(e.data)?['kind'] == 'channels') load();
    });
    _check();
  }

  final Connections _connections;
  final String deviceId;
  late final StreamSubscription<DesktopEvent> _events;
  LinkState? _state;
  bool _disposed = false;

  List<ChannelSummary> channels = const [];
  final members = <String, ChannelMember>{};

  /// 团队 id → 名字
  final teams = <String, String>{};
  bool loaded = false;
  String? error;

  void _check() {
    final state = _connections.state(deviceId);
    if (state == _state) return;
    _state = state;
    if (state == LinkState.ready) load();
  }

  Future<void> load() async {
    final link = _connections.link(deviceId);
    if (link == null) return;
    try {
      final r = obj(await link.call('channels'));
      if (_disposed) return;
      channels = sortChannels([
        for (final c in objList(r['channels'])) ChannelSummary(c),
      ]);
      members
        ..clear()
        ..addEntries([
          for (final m in objList(r['members']))
            MapEntry(str(m['id']) ?? '', ChannelMember(m)),
        ]);
      teams
        ..clear()
        ..addEntries([
          for (final t in objList(r['teams']))
            MapEntry(str(t['id']) ?? '', str(t['name']) ?? ''),
        ]);
      error = null;
    } catch (e) {
      // 连接断了：不报错，重连后按连上重新取
      if (_disposed || linkDropped(e)) return;
      error = '$e';
    }
    loaded = true;
    notifyListeners();
  }

  @override
  void dispose() {
    _disposed = true;
    _connections.removeListener(_check);
    _events.cancel();
    super.dispose();
  }
}

/// 一个频道的时间线：最近一页，往上翻取更早的；开着时电脑推新的
class ChannelTimeline extends ChangeNotifier {
  ChannelTimeline(this._connections, this.deviceId, this.channelId) {
    _connections.addListener(_check);
    _events = _connections.events.listen(_onEvent);
    _check();
  }

  final Connections _connections;
  final String deviceId;
  final String channelId;
  late final StreamSubscription<DesktopEvent> _events;
  LinkState? _state;
  bool _disposed = false;

  List<ChannelEntry> entries = const [];
  bool more = false;
  bool loaded = false;
  bool loadingOlder = false;
  String? error;

  DesktopLink? get _link => _connections.link(deviceId);

  void _check() {
    final state = _connections.state(deviceId);
    if (state == _state) return;
    _state = state;
    if (state == LinkState.ready) _load();
  }

  Future<void> _load() async {
    final link = _link;
    if (link == null) return;
    try {
      final r = obj(await link.call('channelMessages', [channelId]));
      if (_disposed) return;
      entries = [for (final m in objList(r['messages'])) ChannelEntry(m)];
      more = r['more'] == true;
      error = null;
    } catch (e) {
      // 连接断了：不报错，重连后按连上重新取
      if (_disposed || linkDropped(e)) return;
      error = '$e';
    }
    loaded = true;
    notifyListeners();
  }

  Future<void> loadOlder() async {
    final link = _link;
    if (link == null || !more || loadingOlder || entries.isEmpty) return;
    loadingOlder = true;
    notifyListeners();
    try {
      final first = entries.first;
      final r = obj(
        await link.call('channelMessages', [channelId, first.at, first.id]),
      );
      if (_disposed) return;
      final known = {for (final e in entries) e.id};
      entries = [
        for (final m in objList(r['messages']))
          if (!known.contains(str(m['id']))) ChannelEntry(m),
        ...entries,
      ];
      more = r['more'] == true;
    } catch (_) {
      // 下次再翻
    } finally {
      loadingOlder = false;
      if (!_disposed) notifyListeners();
    }
  }

  void _onEvent(DesktopEvent e) {
    if (e.deviceId != deviceId || e.channel != 'channels:message') return;
    final data = objOrNull(e.data);
    if (data?['kind'] != 'channelMessage' || data?['channelId'] != channelId) {
      return;
    }
    final m = objOrNull(data!['message']);
    if (m == null) return;
    entries = mergeEntry(entries, ChannelEntry(m));
    notifyListeners();
  }

  /// 同意 / 拒绝队友派的活（§16.2）：电脑转给云端，云端再核对一次还在不在等；成功后重取这一页
  Future<void> approve(String taskId, bool yes) async {
    final l = _link;
    if (l == null) throw const LinkNotReady();
    await l.call('teamApprove', [taskId, yes]);
    if (!_disposed) await _load();
  }

  /// 能不能在这里操作：连着、这部手机是「可以操作」
  bool get canAct =>
      _link?.state == LinkState.ready && _link?.hello?.access == 'act';

  Future<Object?> _call(String method, List<Object?> args) {
    final l = _link;
    if (l == null) throw const LinkNotReady();
    return l.call(method, args);
  }

  /// 在频道里发一条（等于你在电脑上发言：@ 成员派活，不 @ 交给牵头）；新消息由电脑推回来
  Future<void> post(String text) => _call('channelPost', [
    channelId,
    {'text': text, 'clientId': uuid()},
  ]);

  /// 流程卡上的操作：{type: start | discard | stop | resume, messageId}、gate、answer、answers
  Future<void> flow(Json action) => _call('channelFlow', [channelId, action]);

  /// 任务卡：stop / cancel / retry / continue
  Future<void> task(String taskId, String action) =>
      _call('channelTask', [channelId, taskId, action]);

  /// 任务卡等你确认的那一项：照会话里的审批答（只给允许 / 拒绝）
  Future<void> answerRequest(String sessionId, String requestId, bool allow) =>
      _call('engine:answer', [
        sessionId,
        requestId,
        {'type': allow ? 'allow' : 'deny'},
      ]);

  /// 一条消息里的第 index 张图（放不进一帧时电脑缩小了）
  Future<Json> image(String messageId, int index) async {
    final l = _link;
    if (l == null) throw const LinkNotReady();
    return obj(await l.call('channelImage', [channelId, messageId, index]));
  }

  @override
  void dispose() {
    _disposed = true;
    _connections.removeListener(_check);
    _events.cancel();
    _link?.call('channelUnwatch', [channelId]).catchError((Object _) => null);
    super.dispose();
  }
}
