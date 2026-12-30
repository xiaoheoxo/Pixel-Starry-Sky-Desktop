// 单个步骤的长输出。只给 Flutter 排版当前段，切到末尾时再跳到这段的最后一行。
import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../../i18n/i18n.dart';
import '../../ui/theme/theme.dart';
import '../../ui/theme/tokens.dart';
import '../../ui/theme/type.dart';

/// 优先沿换行分段。兼顾一整行很长和大量短行的日志，保持 UTF-16 和 CRLF 完整。
List<int> outputOffsets(String text) {
  const size = 4096;
  final offsets = [0];
  while (offsets.last < text.length) {
    final start = offsets.last;
    // 剩下不到一段半就均分，避免末行只露出最后几个字符。
    final remaining = text.length - start;
    final limit = remaining > size && remaining < size * 1.5
        ? remaining ~/ 2
        : size;
    var end = (start + limit).clamp(0, text.length);
    var lastBreak = start;
    var lines = 0;
    for (var i = start; i < end; ++i) {
      if (text.codeUnitAt(i) == 10) {
        lastBreak = i + 1;
        if (++lines == 160) {
          end = lastBreak;
          break;
        }
      }
    }
    if (end < text.length && end != lastBreak) {
      if (lastBreak - start >= size ~/ 2) {
        end = lastBreak;
      } else {
        final ch = text.codeUnitAt(end - 1);
        if (ch >= 0xd800 && ch <= 0xdbff ||
            ch == 13 && text.codeUnitAt(end) == 10) {
          end--;
        }
      }
    }
    offsets.add(end);
  }
  return offsets;
}

class StepOutput extends StatefulWidget {
  const StepOutput({
    super.key,
    required this.header,
    required this.text,
    required this.outputLength,
    required this.partial,
    required this.diff,
  });

  final Widget header;
  final String text;
  // 命令和输出放在同一段方便复制，收到的输出长度不计命令本身。
  final int? outputLength;
  final bool partial;
  final bool diff;

  @override
  State<StepOutput> createState() => _StepOutputState();
}

class _StepOutputState extends State<StepOutput> {
  final _scroll = ScrollController(keepScrollOffset: false);
  late List<int> _offsets = outputOffsets(widget.text);
  int _index = 0;
  TextSelection? _selection;
  bool _copied = false;

  @override
  void didUpdateWidget(StepOutput oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.text != widget.text) {
      _offsets = outputOffsets(widget.text);
      _index = 0;
      _selection = null;
      _copied = false;
      _position(false);
    }
  }

  @override
  void dispose() {
    _scroll.dispose();
    super.dispose();
  }

  void _position(bool end) {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted && _scroll.hasClients) {
        _scroll.jumpTo(end ? _scroll.position.maxScrollExtent : 0);
      }
    });
  }

  void _show(int index, {bool end = false}) {
    setState(() {
      _index = index;
      _selection = null;
      _copied = false;
    });
    _position(end);
  }

  void _select(TextSelection selection, SelectionChangedCause? cause) {
    setState(() {
      _selection = selection.isValid && !selection.isCollapsed
          ? selection
          : null;
      _copied = false;
    });
  }

  Future<void> _copy(String text, TextSelection selection) async {
    await Clipboard.setData(ClipboardData(text: selection.textInside(text)));
    if (mounted && _selection == selection) setState(() => _copied = true);
  }

  @override
  Widget build(BuildContext context) {
    final c = context.colors;
    final count = _offsets.length - 1;
    final page = count == 0
        ? ''
        : widget.text.substring(_offsets[_index], _offsets[_index + 1]);
    final selection = _selection;
    final length = widget.outputLength ?? widget.text.length;
    // 区间针对收到的文本；宿主可能只保留过头尾，不能当作原始日志的偏移。
    final prefix = widget.text.length - length;
    final first = (_offsets[_index] - prefix).clamp(0, length) + 1;
    final last = count == 0 ? 0 : _offsets[_index + 1] - prefix;
    final style = TextStyle(
      fontSize: Fs.meta,
      height: 1.45,
      fontFamily: 'monospace',
      color: c.textSecondary,
    );
    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Flexible(
          child: SingleChildScrollView(
            controller: _scroll,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                widget.header,
                Container(
                  padding: const EdgeInsets.all(Gap.m),
                  decoration: BoxDecoration(
                    color: c.bgSubtle,
                    borderRadius: BorderRadius.circular(Radii.code),
                  ),
                  child: page.isEmpty
                      ? Text(L('暂无输出', 'No output yet'), style: style)
                      : widget.diff
                      ? SelectableText.rich(
                          _diff(page, c),
                          key: ValueKey(_index),
                          style: style,
                          onSelectionChanged: _select,
                        )
                      : SelectableText(
                          page,
                          key: ValueKey(_index),
                          style: style,
                          onSelectionChanged: _select,
                        ),
                ),
              ],
            ),
          ),
        ),
        Row(
          children: [
            Expanded(
              child: Text(
                [
                  if (widget.partial) L('部分输出', 'Partial output'),
                  if (count > 1 && last >= first)
                    L(
                      '$first–$last / 已收 $length 字符',
                      '$first–$last / $length chars received',
                    )
                  else
                    L('已收到 $length 个字符', '$length chars received'),
                ].join(' · '),
                style: TextStyle(
                  color: widget.partial ? c.warn : c.textMuted,
                  fontSize: Fs.meta,
                ),
              ),
            ),
            Flexible(
              child: TextButton(
                onPressed: selection == null || selection.end > page.length
                    ? null
                    : () => _copy(page, selection),
                child: Text(
                  _copied ? L('已复制', 'Copied') : L('复制所选', 'Copy selection'),
                ),
              ),
            ),
          ],
        ),
        if (count > 1 || page.length > 200 || page.split('\n').length > 8)
          Row(
            children: [
              TextButton(
                onPressed: () => _show(0),
                child: Text(L('开头', 'Start')),
              ),
              IconButton(
                tooltip: L('上一段', 'Previous section'),
                onPressed: _index > 0 ? () => _show(_index - 1) : null,
                icon: const Icon(Icons.chevron_left),
              ),
              Expanded(
                child: FittedBox(
                  fit: BoxFit.scaleDown,
                  child: Text(
                    '${_index + 1} / $count',
                    style: TextStyle(fontSize: Fs.list, color: c.textSecondary),
                  ),
                ),
              ),
              IconButton(
                tooltip: L('下一段', 'Next section'),
                onPressed: _index + 1 < count ? () => _show(_index + 1) : null,
                icon: const Icon(Icons.chevron_right),
              ),
              TextButton(
                onPressed: () => _show(count - 1, end: true),
                child: Text(L('末尾', 'End')),
              ),
            ],
          ),
      ],
    );
  }

  TextSpan _diff(String text, AppColors c) {
    final lines = text.split('\n');
    return TextSpan(
      children: [
        for (final (i, line) in lines.indexed)
          TextSpan(
            text: i < lines.length - 1 ? '$line\n' : line,
            style: TextStyle(
              backgroundColor: line.startsWith('+') && !line.startsWith('+++')
                  ? c.success.withValues(alpha: 0.12)
                  : line.startsWith('-') && !line.startsWith('---')
                  ? c.danger.withValues(alpha: 0.12)
                  : null,
              color: line.startsWith('@@') ? c.textFaint : null,
            ),
          ),
      ],
    );
  }
}
