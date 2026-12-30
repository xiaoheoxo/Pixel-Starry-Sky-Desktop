// 手机对一个会话能做的操作（照网页版各组件里的 link.call）：发送、停止、作答、队列、改设置、改名、置顶、归档、新建。
// 只管调用和把电脑回的错误代码换成人话；界面状态（忙、出错）由各组件自己管。
import 'dart:async';

import '../connection/connections.dart';
import '../connection/desktop_link.dart';
import '../i18n/i18n.dart';
import '../protocol/json.dart';
import 'image_gen.dart';
import 'mode.dart';
import 'queue.dart';
import 'retry.dart';
import 'sources.dart';

/// 电脑回的错误代码 → 给人看的话；别的原样
String actionError(Object e) {
  if (e is SendProblem) return e.state.message;
  final code = '$e'.replaceFirst(RegExp(r'^Exception: '), '');
  return switch (code) {
    'MOBILE_FORBIDDEN' => L(
      '这部手机是「只看」，要在电脑上处理。',
      'This phone is set to “View only”. Handle this on the computer.',
    ),
    'MOBILE_UNSUPPORTED' => L(
      '电脑上的像素星空版本较旧，先更新电脑版。',
      'The PixelSky app on your computer is out of date. Update it first.',
    ),
    'MOBILE_BAD_ARGUMENT' => L(
      '电脑不接受这个设置。',
      "The computer didn't accept this setting.",
    ),
    'MOBILE_NOT_READY' => L('还没连上电脑。', 'Not connected to the computer yet.'),
    'SESSION_RUNNING' => L('这个会话还在运行。', 'This conversation is still running.'),
    _ when code.startsWith('RPC_TIMEOUT') => L(
      '电脑没有回应，稍后再试。',
      "The computer didn't respond. Try again later.",
    ),
    _ => queueErrorText(code),
  };
}

/// 一张待发的图片（packages/protocol 的 ImageAttachment）
typedef Attachment = Json;

/// 回退的结果（电脑网关 phoneRewind）：放回输入框的文字、手机发得出的图片，没带回的附件个数，能不能撤销
class Rewound {
  Rewound(Json r)
    : text = str(r['text']) ?? '',
      attachments = objList(r['attachments']),
      dropped = (r['dropped'] as num?)?.toInt() ?? 0,
      undoable = r['undoable'] == true;
  final String text;
  final List<Attachment> attachments;
  final int dropped;
  final bool undoable;
}

/// 旁聊的一轮问答
typedef SideTurn = ({String question, String answer});

/// accepted 还可能表示队列项被合并或关闭，不能据此推断模型已执行。
enum SendState {
  queued,
  received,
  cancelled,
  failed,
  uncertain,
  unknown;

  bool get delivered => this == queued || this == received;

  String get message => switch (this) {
    queued => L('已排队', 'Queued'),
    received => L('电脑已接收', 'Received by computer'),
    cancelled => L('这条消息已撤回，内容已保留。', 'Cancelled. Your draft was kept.'),
    failed => L(
      '发送失败，请在会话队列中处理。',
      'Sending failed. Check the conversation queue.',
    ),
    uncertain => L(
      '电脑正在等待核对，请查看会话队列。',
      'Check the pending item in the conversation queue.',
    ),
    unknown => L(
      '结果待确认，请先检查会话。',
      'Delivery unconfirmed. Check the conversation first.',
    ),
  };

  static SendState parse(Object? status) => switch (status) {
    'queued' => queued,
    'dispatching' || 'running' || 'delivering' || 'accepted' => received,
    'cancelled' => cancelled,
    'failed' => failed,
    'uncertain' => uncertain,
    _ => unknown,
  };
}

class SendProblem implements Exception {
  const SendProblem(this.state);
  final SendState state;
}

class SessionActions {
  SessionActions(
    this._connections,
    this.deviceId,
    this.sessionId, {
    this.synchronized,
    this.snapshot,
  });
  final Connections _connections;
  final String deviceId;
  final String sessionId;

  /// 会话页弹出的面板也要等新快照。通知快捷操作另有即时核对。
  final bool Function()? synchronized;
  final Json? Function()? snapshot;

  DesktopLink? get link => _connections.link(deviceId);

  /// 这部手机能操作（连上了，而且不是「只看」）
  bool get canAct =>
      link?.state == LinkState.ready &&
      link?.hello?.access == 'act' &&
      (synchronized?.call() ?? true);

  Future<Object?> _call(
    String method, [
    List<Object?> args = const [],
    Duration? timeout,
  ]) {
    final l = link;
    if (l == null || synchronized?.call() == false) {
      return Future.error(const LinkNotReady());
    }
    if (l.state == LinkState.ready && l.hello?.access != 'act') {
      return Future.error(Exception('MOBILE_FORBIDDEN'));
    }
    return l.call(method, [sessionId, ...args], timeout);
  }

  // 上次没发成功的内容和它的 ID：原样重发时沿用（retry.dart）
  final _attempts = SendAttempts();

  /// 发一条消息（运行中时由电脑排队）。失败抛出，内容不变再发时沿用同一个 ID
  Future<SendState> send(
    String text, [
    List<Attachment> attachments = const [],
    SendAttempts? draftAttempts,
  ]) async {
    // 旧网关会把超长内容直接截短，不能在收到半条消息的回执后清掉原稿。
    if (text.length > 100000) {
      throw Exception(
        L('内容过长，请拆成几条发送。', 'Message too long. Split it into shorter messages.'),
      );
    }
    final attempts = draftAttempts ?? _attempts;
    final current = attempts.begin(
      sendKey(sessionId, text, [
        for (final a in attachments) a['id'] as String,
      ]),
    );
    return _submit(attempts, current, text, attachments);
  }

  SendState? _queued(String id) {
    if (!canAct) return null;
    for (final row in objList(snapshot?.call()?['queue'])) {
      if (row['id'] == id) return SendState.parse(row['status']);
    }
    return null;
  }

  SendState _receipt(Object? raw, String id) {
    final row = obj(raw);
    return row['queueId'] == id
        ? SendState.parse(row['status'])
        : SendState.unknown;
  }

  /// 只读核对。不依赖消息文字，旧电脑和已经过期的回执都可能查不到。
  Future<SendState> checkSend(SendAttempt attempt) async {
    if (!canAct) throw const LinkNotReady();
    final local = _queued(attempt.id);
    if (local != null) return local;
    if (link?.hello?.sendStatus != true) return SendState.unknown;
    final raw = await _call('sendStatus', [attempt.id]);
    return _queued(attempt.id) ?? _receipt(raw, attempt.id);
  }

  Future<SendState> _submit(
    SendAttempts attempts,
    SendAttempt current,
    String text,
    List<Attachment> attachments,
  ) async {
    if (!canAct) {
      if (link?.state == LinkState.ready && link?.hello?.access != 'act') {
        throw Exception('MOBILE_FORBIDDEN');
      }
      throw const LinkNotReady();
    }
    // 同样的消息已在队列里就直接反馈实况，尤其不能把 failed 当成新入队。
    var state = _queued(current.id);
    if (state == null) {
      try {
        final raw = await _call('engine:send', [
          {
            'text': text,
            'clientMessageId': current.id,
            if (attachments.isNotEmpty) 'attachments': attachments,
          },
        ]);
        // 旧网关可能只回 RPC 成功，没有回执字段。
        state =
            _queued(current.id) ??
            (raw == null ? SendState.received : _receipt(raw, current.id));
      } catch (e) {
        if (e is! TimeoutException &&
            !linkDropped(e) &&
            !'$e'.startsWith('RPC_TIMEOUT')) {
          rethrow;
        }
        state = _queued(current.id) ?? SendState.unknown;
      }
    }
    // 等回执时已经从队列撤回，迟到的 queued 不能清稿。
    if (!attempts.matches(current.id)) {
      throw const SendProblem(SendState.cancelled);
    }
    if (state.delivered || state == SendState.cancelled) {
      attempts.confirm(current);
    } else if (state == SendState.unknown) {
      attempts.unconfirmed(current);
    } else {
      attempts.dismiss(current);
    }
    if (!state.delivered) throw SendProblem(state);
    return state;
  }

  final _retry = SendAttempts();

  /// 出错后「重试」：发「继续」；同一条错误再点沿用上次的 ID
  Future<void> retry(String noticeId) async {
    final text = L('继续', 'Continue');
    final current = _retry.begin(
      sendKey('$sessionId/$noticeId', text, const []),
    );
    await _submit(_retry, current, text, const []);
  }

  /// 在当前对话里生成图片，也需要可操作权限和有效的会话快照。
  Future<void> generateImage(Json input) => _call('imageGenerate', [input]);

  Future<void> interrupt() => _call('engine:interrupt');

  /// 压缩上下文（§18，要「可以操作」）
  Future<void> compact() => _call('engine:compact');

  /// 审批 / 提问的决定：{type: allow | deny | allow_always(scope) | answer(answers)}
  Future<void> answer(String requestId, Json decision) =>
      _call('engine:answer', [requestId, decision]);

  // 队列
  Future<void> runQueuedNow(String id) => _call('engine:runQueuedNow', [id]);
  Future<void> steerQueued(String id, String turnId) =>
      _call('engine:steerQueued', [id, turnId]);
  Future<void> moveQueued(String id, Object? to) =>
      _call('engine:moveQueued', [id, to]);
  Future<void> dismissQueued(String id) => _call('engine:dismissQueued', [id]);
  Future<void> resumeQueue() => _call('engine:resumeQueue');

  /// 撤回：返回撤回的文字（放回输入框）
  Future<String?> cancelQueued(String id) async {
    final r = await _call('engine:cancelQueued', [id]);
    return r is String ? r : null;
  }

  /// 编辑重发：回退到自己的这条消息（只回退对话，电脑上的文件不动，docs/mobile-app.md §14.3），
  /// 返回要放回输入框的文字和图片
  Future<Rewound> rewind(String userItemId) async =>
      Rewound(obj(await _call('engine:rewind', [userItemId])));

  /// 撤销上一次回退（发出新消息之前）
  Future<void> undoRewind() => _call('engine:undoRewind');

  /// 旁聊（docs/mobile-app.md §15.3）：不打断正在跑的这一轮问一句，返回回答。
  /// history 是这次旁聊里之前的问答（只在手机内存里）；等 AI 回答，最多 3 分钟
  Future<String> sideQuestion(String question, List<SideTurn> history) async {
    final r = await _call('engine:sideQuestion', [
      question,
      [
        for (final t in history.skip(
          history.length > 10 ? history.length - 10 : 0,
        ))
          {'question': _clipSide(t.question), 'answer': _clipSide(t.answer)},
      ],
    ], const Duration(minutes: 3));
    return r is String ? r : '';
  }

  /// 停掉正在问的那一句
  Future<void> cancelSideQuestion() => _call('engine:cancelSideQuestion');

  static String _clipSide(String text) {
    if (text.length <= 20000) return text;
    final end = text.codeUnitAt(19999);
    return text.substring(0, end >= 0xd800 && end <= 0xdbff ? 19999 : 20000);
  }

  /// 改设置：permissionMode / model / effort / fast / thinkingSummaries
  Future<void> update(Json patch) => _call('engine:updateSession', [patch]);
  Future<void> rename(String title) => _call('engine:renameSession', [title]);
  Future<void> pin(bool pinned) => _call('engine:setSessionPinned', [pinned]);

  /// 归档；stop 为 true 时先停止正在运行的
  Future<void> archive({bool stop = false}) =>
      _call('engine:archiveSession', [true, stop]);
}

/// 和具体会话无关的调用：模型目录、默认引擎、新建会话
class DesktopActions {
  DesktopActions(this._connections, this.deviceId);
  final Connections _connections;
  final String deviceId;

  DesktopLink? get link => _connections.link(deviceId);

  Future<Object?> _call(String method, [List<Object?> args = const []]) {
    final l = link;
    if (l == null) return Future.error(const LinkNotReady());
    return l.call(method, args);
  }

  static final _catalogs = <String, List<EngineModel>>{};

  /// 引擎的模型目录；同一台电脑、同一个引擎只取一次。旧电脑抛 MOBILE_UNSUPPORTED，别的错当作没有目录
  Future<List<EngineModel>> catalog(String engine) async {
    final key = '$deviceId/$engine';
    final cached = _catalogs[key];
    if (cached != null) return cached;
    try {
      final r = obj(await _call('engine:catalog', [engine]));
      return _catalogs[key] = markCurrentModel([
        for (final m in objList(r['models'])) EngineModel(m),
      ], str(r['currentModel']));
    } catch (e) {
      if ('$e' == 'MOBILE_UNSUPPORTED') rethrow;
      return const [];
    }
  }

  /// 这个引擎在电脑上配好的额度来源（docs/mobile-app.md §14.4）；旧电脑抛 MOBILE_UNSUPPORTED
  Future<PhoneSources> sources(String engine) async =>
      PhoneSources(obj(await _call('sources', [engine])));

  /// 电脑上的默认引擎（engine）、允不允许手机开完全放行（allowFull，旧电脑没有）；取不到为空
  Future<Json> defaults() async {
    try {
      return obj(await _call('defaults'));
    } catch (_) {
      return const {};
    }
  }

  /// 能生图的平台线路（docs/mobile-app.md §24.7）；电脑没登录、没线路时 routes 为 null、原因在 error。旧电脑抛 MOBILE_UNSUPPORTED
  Future<({List<ImageRoute>? routes, String? error})> imageRoutes() async {
    final j = obj(await _call('imageRoutes'));
    return (
      routes: j['routes'] is List
          ? [for (final r in objList(j['routes'])) ImageRoute(r)]
          : null,
      error: str(j['error']),
    );
  }

  /// 新建会话，返回会话 id
  Future<String> createSession(Json settings) async {
    final record = obj(await _call('engine:createSession', [settings]));
    return record['id'] as String;
  }
}
