// 「生成图片」面板（docs/mobile-app.md §24.7）：写描述，选线路、尺寸、张数，按钮上写估价。
// 生成在电脑上跑、花电脑登录的平台余额；电脑没登录或没有能生图的线路时按钮灰掉并写原因。
import 'package:material_ui/material_ui.dart';

import '../../data/actions.dart';
import '../../data/image_gen.dart';
import '../../data/mode.dart';
import '../../data/sources.dart' show rateText;
import '../../i18n/i18n.dart';
import '../../protocol/json.dart';
import '../../ui/theme/tokens.dart';
import '../../ui/theme/type.dart';
import '../../ui/widgets.dart';
import 'mode_sheet.dart';

/// 打开面板；开始生成了返回 true（调用方清掉输入框里拿来当描述的字）
Future<bool> showImageGen(
  BuildContext context,
  DesktopActions desktop,
  Future<void> Function(Json) generate,
  String prompt,
) async =>
    await showPanel<bool>(
      context,
      (_) =>
          _ImageGenSheet(desktop: desktop, generate: generate, prompt: prompt),
    ) ??
    false;

class _ImageGenSheet extends StatefulWidget {
  const _ImageGenSheet({
    required this.desktop,
    required this.generate,
    required this.prompt,
  });
  final DesktopActions desktop;
  final Future<void> Function(Json) generate;
  final String prompt;

  @override
  State<_ImageGenSheet> createState() => _ImageGenSheetState();
}

class _ImageGenSheetState extends State<_ImageGenSheet> {
  late final _prompt = TextEditingController(text: widget.prompt);
  List<ImageRoute>? _routes;
  bool _loading = true;
  String? _error;
  String? _route;
  String _size = imageSizes.first;
  int _n = 1;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    _prompt.addListener(() => setState(() {}));
    widget.desktop.imageRoutes().then(
      (r) {
        if (!mounted) return;
        setState(() {
          _loading = false;
          _routes = r.routes;
          _error = r.error;
          _route = r.routes?.firstOrNull?.id;
        });
      },
      onError: (Object e) {
        if (!mounted) return;
        setState(() {
          _loading = false;
          _error = '$e' == 'MOBILE_UNSUPPORTED'
              ? L(
                  '电脑上的像素星空版本较旧，还不能从手机生成图片。',
                  "The computer's PixelSky is out of date and can't generate images from the phone yet.",
                )
              : actionError(e);
        });
      },
    );
  }

  @override
  void dispose() {
    _prompt.dispose();
    super.dispose();
  }

  Future<void> _go() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.generate({
        'groupId': _route,
        'prompt': _prompt.text.trim(),
        'size': _size,
        'n': _n,
      });
      if (mounted) Navigator.pop(context, true);
    } catch (e) {
      if (mounted) {
        setState(() {
          _busy = false;
          _error = actionError(e);
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final c = context.colors;
    final routes = _routes ?? const <ImageRoute>[];
    ImageRoute? route;
    for (final r in routes) {
      if (r.id == _route) route = r;
    }
    final cost = route == null ? null : imageCost(route, _size, _n);
    final ready = route != null && _prompt.text.trim().isNotEmpty;
    return ModePanel(
      title: L('生成图片', 'Generate images'),
      busy: _loading || _busy,
      error: _error,
      note: L(
        '在电脑上生成，花电脑登录的像素星空账号余额；图会出现在这个对话里。',
        "Generated on the computer with its PixelSky account balance; the images appear in this conversation.",
      ),
      header: Padding(
        padding: const EdgeInsets.only(top: 14),
        child: TextField(
          controller: _prompt,
          minLines: 2,
          maxLines: 5,
          textCapitalization: TextCapitalization.sentences,
          style: TextStyle(fontSize: Fs.prose, color: c.text),
          decoration: InputDecoration(
            hintText: L('描述想要的图', 'Describe the image you want'),
            hintStyle: TextStyle(color: c.textFaint),
            filled: true,
            fillColor: c.bgSubtle,
            border: OutlineInputBorder(
              borderRadius: BorderRadius.circular(16),
              borderSide: BorderSide.none,
            ),
          ),
        ),
      ),
      groups: [
        if (routes.length > 1)
          ModeGroup(
            title: L('线路', 'Route'),
            options: [
              for (final r in routes)
                ModeOption(
                  r.id,
                  r.name,
                  hint: L('倍率 ${rateText(r.rate)}', 'Rate ${rateText(r.rate)}'),
                ),
            ],
            value: _route ?? '',
            onPick: (v) => setState(() => _route = v),
          ),
        ModeGroup(
          title: L('尺寸', 'Size'),
          segmented: true,
          options: [
            for (final s in imageSizes) ModeOption(s, s.replaceFirst('x', '×')),
          ],
          value: _size,
          onPick: (v) => setState(() => _size = v),
        ),
        ModeGroup(
          title: L('张数', 'Count'),
          segmented: true,
          options: [for (final n in imageCounts) ModeOption('$n', '$n')],
          value: '$_n',
          onPick: (v) => setState(() => _n = int.parse(v)),
        ),
      ],
      footer: Padding(
        padding: const EdgeInsets.only(top: 16),
        child: PrimaryButton(
          label: cost != null
              ? L(
                  '生成 · 约 ${usdText(cost)}',
                  'Generate · about ${usdText(cost)}',
                )
              : route != null
              ? L('生成 · 按实际扣费', 'Generate · billed as used')
              : L('生成', 'Generate'),
          busy: _busy,
          onPressed: ready ? _go : null,
        ),
      ),
    );
  }
}
