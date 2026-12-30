// 异步提问和「下一步」随对话滚动，不挡住普通输入框或停止按钮。
import 'package:material_ui/material_ui.dart';

import '../../data/actions.dart';
import '../../data/questions.dart';
import '../../data/reply_prompt.dart';
import '../../i18n/i18n.dart';
import '../../ui/theme/theme.dart';
import '../../ui/theme/tokens.dart';
import '../../ui/theme/type.dart';
import 'approval_card.dart' show QuestionField;

class ReplyCard extends StatefulWidget {
  const ReplyCard({
    super.key,
    required this.prompt,
    required this.canAct,
    required this.running,
    required this.onSend,
    required this.onSkip,
    this.memory,
  });

  final ReplyPrompt prompt;
  final bool canAct;
  final bool running;
  final Future<void> Function(String text) onSend;
  final VoidCallback onSkip;
  final ReplyMemory? memory;

  @override
  State<ReplyCard> createState() => _ReplyCardState();
}

class _ReplyCardState extends State<ReplyCard>
    with AutomaticKeepAliveClientMixin {
  final _local = ReplyMemory();
  ReplyMemory get _memory => widget.memory ?? _local;
  bool _sending = false;
  String? _error;

  // 上滑回看模型的说明后，保留已选的选项和手填的答案。
  @override
  bool get wantKeepAlive => true;

  @override
  void dispose() {
    _local.dispose();
    super.dispose();
  }

  Future<void> _send(String text) async {
    if (_sending || !widget.canAct || _memory.sending) return;
    setState(() {
      _sending = true;
      _error = null;
    });
    try {
      await widget.onSend(text);
    } catch (e) {
      if (mounted) {
        setState(() {
          _sending = false;
          _error =
              e is SendProblem &&
                  e.state == SendState.unknown &&
                  widget.memory?.attempts.pending != null
              ? null
              : actionError(e);
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    final c = context.colors;
    final prompt = widget.prompt;
    final busy = _sending || _memory.sending;
    final off = !widget.canAct || busy;
    final title = TextStyle(
      fontSize: Fs.ui,
      fontWeight: FontWeight.w600,
      color: c.text,
    );
    return Container(
      margin: const EdgeInsets.only(top: Gap.s),
      padding: const EdgeInsets.fromLTRB(Gap.l, Gap.xs, Gap.l, Gap.m),
      decoration: BoxDecoration(
        color: c.bgSurface,
        borderRadius: BorderRadius.circular(Radii.card),
        border: Border.all(color: c.borderCard),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Icon(
                prompt is NextStep
                    ? Icons.arrow_circle_right_outlined
                    : Icons.help_outline,
                size: 18,
                color: c.accentText,
              ),
              const SizedBox(width: Gap.s),
              Expanded(
                child: Text(
                  prompt is NextStep
                      ? L('下一步', 'Next step')
                      : L('模型提问', 'Questions'),
                  style: title.copyWith(color: c.accentText),
                ),
              ),
              if (busy)
                const SizedBox.square(
                  dimension: 18,
                  child: CircularProgressIndicator(strokeWidth: 2),
                ),
              TextButton(
                onPressed: busy ? null : widget.onSkip,
                child: Text(L('跳过', 'Skip')),
              ),
            ],
          ),
          if (prompt is NextStep) ...[
            Text(
              prompt.recap,
              style: TextStyle(
                fontSize: Fs.list,
                height: Lh.ui,
                color: c.textSecondary,
              ),
            ),
            const SizedBox(height: Gap.m),
            Text(prompt.ask, style: title),
            const SizedBox(height: Gap.s),
            Wrap(
              spacing: Gap.s,
              children: [
                for (final (i, action) in prompt.actions.indexed)
                  if (i == 0)
                    FilledButton(
                      onPressed: off ? null : () => _send(action),
                      child: Text(action),
                    )
                  else
                    OutlinedButton(
                      onPressed: off ? null : () => _send(action),
                      child: Text(action),
                    ),
              ],
            ),
          ],
          if (prompt is AsyncQuestions) ..._questions(prompt, off),
          if (!widget.canAct || _error != null)
            Text(
              _error ??
                  L(
                    '未连接或只有查看权限，暂时无法回复。',
                    'Offline or view only. Replies are disabled.',
                  ),
              style: TextStyle(
                fontSize: Fs.meta,
                color: _error == null ? c.textMuted : c.danger,
              ),
            ),
        ],
      ),
    );
  }

  List<Widget> _questions(AsyncQuestions prompt, bool off) {
    final drafts = _memory.choicesFor(prompt);
    final answers = collectAnswers(prompt.questions, drafts);
    final recommended = recommendedAnswers(prompt.questions);
    return [
      for (final q in prompt.questions)
        QuestionField(
          question: q,
          key: ValueKey((prompt.identity, q.question)),
          draft: drafts[q.question] ?? emptyDraft,
          disabled: off,
          onChange: (d) => setState(() => drafts[q.question] = d),
        ),
      const SizedBox(height: Gap.s),
      Wrap(
        alignment: WrapAlignment.end,
        spacing: Gap.s,
        children: [
          if (recommended != null && prompt.questions.length > 1)
            OutlinedButton(
              onPressed: off ? null : () => _send(prompt.reply(recommended)),
              child: Text(L('都按推荐', 'Use all recommended')),
            ),
          FilledButton(
            onPressed: off || answers == null
                ? null
                : () => _send(prompt.reply(answers)),
            child: Text(
              widget.running
                  ? L('排队发送', 'Queue reply')
                  : L('提交回答', 'Submit answers'),
            ),
          ),
        ],
      ),
    ];
  }
}
