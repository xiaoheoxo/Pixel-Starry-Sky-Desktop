// 只在当前 App 进程中保留。通知切页时，新页面可能在旧页面销毁前就打开了同一会话。
import 'dart:async';

import 'package:flutter/widgets.dart';

import '../i18n/i18n.dart';
import '../protocol/json.dart';
import 'images.dart';
import 'reply_prompt.dart';
import 'retry.dart';

typedef ReadingPoint = ({String key, double inset, double pixels});
// 新建中的会话用独立的 Object 占位，电脑回了编号才换成 String。
typedef _Target = ({String device, Object session});

class SessionDrafts {
  final _entries = <_Target, SessionDraft>{};

  // 每条消息的图片已压缩到 640 KB 以内。只保留最近六个离开页面的图片草稿。
  static const imageLimit = 6;

  SessionDraft open(String device, String session) {
    final key = (device: device, session: session);
    final draft = _entries.remove(key) ?? SessionDraft._(key);
    _entries[key] = draft;
    draft._readers++;
    return draft;
  }

  SessionDraft create(String device, String? text) {
    final key = (device: device, session: Object());
    return _entries[key] = SessionDraft._(key)
      .._readers = 1
      ..text = text ?? '';
  }

  /// 复用同一个控制器，保留发送期间的编辑、图片和正在核对的消息编号。
  bool bind(SessionDraft draft, String session) {
    final key = (device: draft._key.device, session: session);
    if (draft.removed ||
        draft._key.session is String ||
        _entries.containsKey(key)) {
      return false;
    }
    _entries.remove(draft._key);
    draft._key = key;
    _entries[key] = draft;
    return true;
  }

  void close(SessionDraft draft) {
    if (--draft._readers > 0) return;
    if (draft.removed || draft._empty || draft._key.session is! String) {
      if (identical(_entries[draft._key], draft)) _entries.remove(draft._key);
      draft.dispose();
    }
    var left = imageLimit;
    for (final entry in _entries.values.toList().reversed) {
      if (entry._readers != 0 ||
          entry.images.images.isEmpty && !entry.images.busy) {
        continue;
      }
      if (--left < 0) {
        entry.images.discardAll();
        entry.images.error = L(
          '草稿中的图片已释放，请重新添加',
          'Please reattach the draft images.',
        );
      }
    }
  }

  /// 会话可能暂时掉出前 200 条。只在收到完整列表时清理由电脑确认过的会话。
  void reconcile(
    String device,
    Set<String> previous,
    Set<String> current, {
    required bool limited,
  }) {
    for (final target
        in _entries.keys.where((k) => k.device == device).toList()) {
      final session = target.session;
      if (session is! String) continue;
      final draft = _entries[target]!;
      if (current.contains(session)) {
        draft._listed = true;
      } else if (draft._listed || previous.contains(session)) {
        draft._listed = true;
        if (!limited) forget(device, session);
      }
    }
  }

  void forget(String device, [String? session]) {
    for (final key in _entries.keys.toList()) {
      if (key.device != device || session != null && key.session != session) {
        continue;
      }
      final draft = _entries.remove(key)!;
      draft.removed = true;
      if (draft._readers == 0) {
        draft.dispose();
      } else {
        draft.clear();
        draft.attempts.clear();
        draft.images.discardAll();
        draft.replies.clear();
        draft.reading = null;
      }
    }
  }

  void dispose() {
    for (final draft in _entries.values) {
      draft.removed = true;
      if (draft._readers == 0) draft.dispose();
    }
    _entries.clear();
  }
}

/// 输入框、长文编辑页共用一份文字和选区。审批卡中的回答不经过这里。
class SessionDraft extends TextEditingController {
  SessionDraft._(this._key);
  _Target _key;
  int _readers = 0;
  bool _listed = false;
  int _revision = 0;
  bool removed = false;
  bool sending = false;
  final images = PendingImages();
  final attempts = SendAttempts();
  final replies = ReplyMemory();
  final receipt = ValueNotifier<String?>(null);
  Timer? _hideReceipt;

  /// 反馈跟随当前会话，切换页面或连续发送时不在全局提示队列里堆积。
  void showReceipt(String message, {bool brief = true}) {
    if (removed || _readers == 0) return;
    _hideReceipt?.cancel();
    receipt.value = message;
    _hideReceipt = Timer(
      Duration(seconds: brief ? 2 : 4),
      () => receipt.value = null,
    );
  }

  int? _sentRevision;
  List<String> _sentFiles = const [];
  ReadingPoint? reading;

  bool get hasContent =>
      text.isNotEmpty || images.images.isNotEmpty || images.busy;
  bool get _empty =>
      !hasContent &&
      reading == null &&
      images.error == null &&
      !sending &&
      replies.isEmpty &&
      attempts.pending == null;
  int get revision => _revision;

  @override
  set value(TextEditingValue next) {
    if (next.text != text) _revision++;
    super.value = next;
  }

  /// 即使切页或改回了相同的文字，迟到的回执也不能清掉新草稿。
  Future<void> send(Future<void> Function(String, List<Json>) submit) async {
    if (sending || removed || images.busy) return;
    final sent = revision;
    final message = text.trim();
    final files = List<Json>.of(images.images);
    if (message.isEmpty && files.isEmpty) return;
    sending = true;
    _sentRevision = sent;
    _sentFiles = [for (final file in files) file['id'] as String];
    notifyListeners();
    try {
      await submit(message, files);
      if (removed) return;
      if (sent == revision) clear();
      images.discard(_sentFiles);
    } finally {
      sending = false;
      if (!removed) notifyListeners();
    }
  }

  /// 核对回执时用户可能已经开始写下一条，只能清理当时发送的内容。
  void resolve(SendAttempt sent, {required bool received}) {
    if (removed || sending || !identical(attempts.pending, sent)) return;
    attempts.confirm(sent);
    if (received) {
      if (_sentRevision == revision) clear();
      images.discard(_sentFiles);
    }
    notifyListeners();
  }

  @override
  void dispose() {
    removed = true;
    _hideReceipt?.cancel();
    receipt.dispose();
    attempts.clear();
    replies.dispose();
    images.dispose();
    super.dispose();
  }
}
