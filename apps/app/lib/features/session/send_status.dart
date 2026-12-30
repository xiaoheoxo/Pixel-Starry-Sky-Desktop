// 回执不明时保留原稿。这里只查队列和回执，绝不补发消息。
import 'package:material_ui/material_ui.dart';

import '../../data/actions.dart';
import '../../data/retry.dart';
import '../../data/session_controller.dart';
import '../../data/session_drafts.dart';
import '../../i18n/i18n.dart';
import '../../ui/theme/theme.dart';
import '../../ui/theme/tokens.dart';
import '../../ui/theme/type.dart';

/// 放在对话上沿，不遮住输入框和停止按钮，也不挤动正在看的原文。
class SendFeedback extends StatelessWidget {
  const SendFeedback({super.key, required this.draft});
  final SessionDraft draft;

  @override
  Widget build(BuildContext context) {
    final c = context.colors;
    return IgnorePointer(
      child: ValueListenableBuilder(
        valueListenable: draft.receipt,
        builder: (context, message, _) => message == null
            ? const SizedBox.shrink()
            : Center(
                child: Material(
                  color: c.bgSurface,
                  elevation: 3,
                  borderRadius: BorderRadius.circular(Radii.card),
                  child: Padding(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 14,
                      vertical: 8,
                    ),
                    child: Semantics(
                      liveRegion: true,
                      child: Text(
                        message,
                        style: TextStyle(color: c.text, fontSize: Fs.ui),
                      ),
                    ),
                  ),
                ),
              ),
      ),
    );
  }
}

class SendStatusBar extends StatefulWidget {
  const SendStatusBar({
    super.key,
    required this.draft,
    required this.actions,
    required this.session,
    required this.onConfirmed,
  });

  final SessionDraft draft;
  final SessionActions actions;
  final SessionController session;
  final VoidCallback onConfirmed;

  @override
  State<SendStatusBar> createState() => _SendStatusBarState();
}

class _SendStatusBarState extends State<SendStatusBar> {
  SendAttempt? _checking;

  Future<void> _check(SendAttempt sent, bool reply) async {
    if (_checking != null || !widget.actions.canAct) return;
    final draft = widget.draft;
    final generation = widget.session.generation;
    final attempts = reply ? draft.replies.attempts : draft.attempts;
    bool current() =>
        mounted &&
        !draft.removed &&
        identical(attempts.pending, sent) &&
        widget.actions.canAct &&
        generation == widget.session.generation &&
        !(reply ? draft.replies.sending : draft.sending);

    setState(() => _checking = sent);
    try {
      final state = await widget.actions.checkSend(sent);
      if (!current()) return;
      if (state.delivered || state == SendState.cancelled) {
        if (reply) {
          draft.replies.resolve(sent, received: state.delivered);
        } else {
          draft.resolve(sent, received: state.delivered);
        }
        if (state.delivered) widget.onConfirmed();
      }
      if (mounted) {
        _show(
          state == SendState.unknown
              ? L(
                  '未查到回执。请先检查会话，手机不会自动重发。',
                  'No receipt found. Check the conversation. Nothing will be resent automatically.',
                )
              : state.message,
        );
      }
    } catch (e) {
      if (current()) _show(actionError(e));
    } finally {
      if (mounted) setState(() => _checking = null);
    }
  }

  void _show(String text) {
    if (ModalRoute.of(context)?.isCurrent == true) {
      widget.draft.showReceipt(text, brief: false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final c = context.colors;
    final draft = widget.draft;
    return ListenableBuilder(
      listenable: Listenable.merge([draft, draft.replies]),
      builder: (context, _) {
        final replies = draft.replies;
        if (draft.removed) return const SizedBox.shrink();
        final sending = draft.sending ? null : draft.attempts.pending;
        final reply = sending == null;
        final sent =
            sending ?? (replies.sending ? null : replies.attempts.pending);
        if (sent == null) return const SizedBox.shrink();
        return Container(
          color: c.bgSubtle,
          padding: const EdgeInsets.only(left: 16, right: 4),
          child: Row(
            children: [
              Icon(Icons.schedule, size: 17, color: c.warn),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  reply
                      ? L('回答结果待确认', 'Reply unconfirmed')
                      : L('结果待确认', 'Delivery unconfirmed'),
                  style: TextStyle(color: c.text, fontSize: Fs.meta),
                ),
              ),
              TextButton(
                onPressed: _checking != null || !widget.actions.canAct
                    ? null
                    : () => _check(sent, reply),
                child: Text(
                  identical(_checking, sent)
                      ? L('核对中…', 'Checking…')
                      : L('核对', 'Check'),
                ),
              ),
              IconButton(
                tooltip: L('关闭提示，保留内容', 'Dismiss and keep draft'),
                icon: const Icon(Icons.close, size: 18),
                onPressed: _checking != null
                    ? null
                    : () => setState(() {
                        (reply ? replies.attempts : draft.attempts).dismiss(
                          sent,
                        );
                      }),
              ),
            ],
          ),
        );
      },
    );
  }
}
