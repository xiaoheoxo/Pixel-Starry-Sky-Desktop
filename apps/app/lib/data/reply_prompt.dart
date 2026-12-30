// 桌面 asyncQuestionModel.ts 和 shared/wrapUp.ts 的手机实现。
// 异步提问和「下一步」在会话条目里，回复走普通消息，不占用同步审批的 pending。
import 'dart:convert';

import 'package:flutter/foundation.dart';

import '../i18n/i18n.dart';
import '../protocol/json.dart';
import 'questions.dart';
import 'queue.dart';
import 'retry.dart';

sealed class ReplyPrompt {
  const ReplyPrompt(this.itemId);
  final String itemId;

  /// 流式更新可能沿用条目编号，问题、顺序、选项变化后视作新题。
  String get identity => switch (this) {
    AsyncQuestions(:final questions) => jsonEncode([itemId, questions]),
    NextStep(:final recap, :final ask, :final actions) => jsonEncode([
      itemId,
      recap,
      ask,
      actions,
    ]),
  };
}

/// 每个配对和会话独立持有。只接收 findReplyPrompt 筛过的普通问题，不缓存审批决定。
class ReplyMemory extends ChangeNotifier {
  final dismissed = <String>{};
  final attempts = SendAttempts();
  var _choices = <String, QuestionDraft>{};
  String? _key;
  String? _submitted;
  bool _sending = false;
  bool get sending => _sending;
  bool get isEmpty =>
      _choices.isEmpty &&
      dismissed.isEmpty &&
      !sending &&
      attempts.pending == null;

  Map<String, QuestionDraft> choicesFor(ReplyPrompt prompt) {
    if (_key != prompt.identity) {
      _choices = {};
      _key = prompt.identity;
    }
    return _choices;
  }

  void dismiss(ReplyPrompt prompt) {
    _dismiss(prompt.identity);
    notifyListeners();
  }

  void _dismiss(String identity) {
    dismissed.add(identity);
    if (dismissed.length > 32) dismissed.remove(dismissed.first);
    if (identity == _key) _choices.clear();
  }

  void begin(ReplyPrompt prompt) {
    // 两道题的答案都可能叫「继续」。上一题丢了回执，也不能把新题去重。
    if (_submitted != prompt.identity) attempts.clear();
    _submitted = prompt.identity;
    _sending = true;
    notifyListeners();
  }

  void finish({required bool received}) {
    if (received && _submitted != null) _dismiss(_submitted!);
    if (received) _submitted = null;
    _sending = false;
    notifyListeners();
  }

  void resolve(SendAttempt sent, {required bool received}) {
    if (sending || !identical(attempts.pending, sent)) return;
    attempts.confirm(sent);
    finish(received: received);
  }

  void clear() {
    _submitted = null;
    attempts.clear();
    _key = null;
    _choices.clear();
    dismissed.clear();
  }

  @override
  void dispose() {
    clear();
    super.dispose();
  }
}

class AsyncQuestions extends ReplyPrompt {
  const AsyncQuestions(super.itemId, this.questions);
  final List<Question> questions;

  String reply(Map<String, String> answers) {
    final text = questions.length == 1
        ? answers[questions.single.question]!.trim()
        : questions
              .map((q) => '${q.question}\n${answers[q.question]!.trim()}')
              .join('\n\n');
    // 选项和题目由模型填写，不让它们作为命令发送。
    return _command.hasMatch(text) ? '${L('我的回答', 'My answer')}\n$text' : text;
  }
}

class NextStep extends ReplyPrompt {
  const NextStep(super.itemId, this.recap, this.ask, this.actions);
  final String recap;
  final String ask;
  final List<String> actions;
}

final _command = RegExp(r'^\s*[/!]');
final _marker = RegExp(r'\[pixelsky:wrap_up:([A-Za-z0-9+/=]+)\]');

NextStep? _decodeStep(Item item) {
  final payload = _marker.firstMatch(str(item['output']) ?? '')?.group(1);
  if (payload == null) return null;
  try {
    final data = obj(jsonDecode(utf8.decode(base64Decode(payload))));
    final recap = str(data['recap'])?.trim() ?? '';
    final ask = str(data['ask'])?.trim() ?? '';
    final raw = data['actions'];
    // 工具正常返回时已经截过长度。条目可能来自导入或旧记录，手机上再核对一次。
    if (recap.isEmpty ||
        recap.length > 300 ||
        ask.isEmpty ||
        ask.length > 100 ||
        raw is! List ||
        raw.isEmpty ||
        raw.length > 2) {
      return null;
    }
    final actions = <String>[];
    for (final value in raw) {
      final label = str(value)?.trim() ?? '';
      if (label.isEmpty ||
          label.length > 24 ||
          _command.hasMatch(label) ||
          actions.contains(label)) {
        return null;
      }
      actions.add(label);
    }
    return NextStep(item.id, recap, ask, actions);
  } on FormatException {
    return null;
  }
}

/// 只回看最近一次真实用户消息之后。同步审批先处理，异步问题优先于「下一步」。
ReplyPrompt? findReplyPrompt(
  List<Item> items,
  Json snapshot,
  Set<String> dismissed,
) {
  if (objList(snapshot['pending']).isNotEmpty ||
      queueOf(snapshot).any(
        (q) =>
            q.reconnect == null &&
            !q.held &&
            (q.status == 'queued' || isPending(q)),
      )) {
    return null;
  }
  Item? lastStep;
  for (final item in items.reversed) {
    if (item.isUser &&
        !item.containsKey('reconnect') &&
        item['dismissed'] != true) {
      break;
    }
    if (truthy(item['subagent'])) continue;
    if (item.kind == 'assistant' &&
        (item.status == 'completed' || item.status == 'running') &&
        !dismissed.contains(item.id)) {
      final questions = [
        for (final q in objList(item['questions'])) Question(q),
      ];
      if (questions.isNotEmpty &&
          questions.every((q) => q.question.trim().isNotEmpty && !q.secret)) {
        final prompt = AsyncQuestions(item.id, questions);
        if (!dismissed.contains(prompt.identity)) return prompt;
      }
    }
    if (lastStep == null &&
        snapshot['state'] == 'idle' &&
        !truthy(snapshot['turnId']) &&
        item.kind == 'tool' &&
        item.status == 'completed') {
      final name = str(item['name']) ?? '';
      if (name.contains('pixelsky_turn') && name.contains('wrap_up')) {
        lastStep = item;
      }
    }
  }
  // 最后一次没有提问，或已经跳过时，不再翻出前一次的问题。
  if (lastStep == null || dismissed.contains(lastStep.id)) return null;
  final step = _decodeStep(lastStep);
  return step != null && !dismissed.contains(step.identity) ? step : null;
}
