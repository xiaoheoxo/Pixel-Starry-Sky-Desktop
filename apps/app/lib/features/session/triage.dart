// 只在开始和结束一批时核对电脑。缓存和断线期间的空列表不能证明任务已完成。
import 'package:material_ui/material_ui.dart';

import '../../app/scope.dart';
import '../../connection/desktop_link.dart';
import '../../data/notify.dart';
import '../../i18n/i18n.dart';
import '../../ui/theme/tokens.dart';
import '../../ui/theme/type.dart';
import '../../ui/widgets.dart';
import '../home/home_screen.dart';
import 'session_screen.dart';

/// 小组件没有指定电脑，各台独立核对，打开第一台确认有待办的电脑。
void openTriage(BuildContext context, String? device, {Triage? finished}) {
  final route = MaterialPageRoute<void>(
    builder: (_) => _Checks(device: device, finished: finished),
  );
  final nav = Navigator.of(context);
  if (finished == null) {
    nav.push(route);
  } else {
    nav.pushReplacement(route);
  }
}

class _Checks extends StatefulWidget {
  const _Checks({this.device, this.finished});
  final String? device;
  final Triage? finished;

  @override
  State<_Checks> createState() => _ChecksState();
}

class _ChecksState extends State<_Checks> {
  bool _opening = false;

  Future<void> _start(String id) async {
    if (_opening || ModalRoute.of(context)?.isCurrent != true) return;
    final services = AppScope.read(context);
    final connections = services.connections;
    _opening = true;
    try {
      if (widget.device == null && connections.active?.deviceId != id) {
        await connections.select(id);
      }
      if (!mounted ||
          ModalRoute.of(context)?.isCurrent != true ||
          !services.lists.isCurrent(id) ||
          widget.device == null && connections.active?.deviceId != id) {
        return;
      }
      final batch = Triage.start(services.lists.get(id).sessions);
      if (batch != null) {
        openSession(context, id, batch.ids.first, triage: batch, replace: true);
      }
    } finally {
      _opening = false;
    }
  }

  @override
  Widget build(BuildContext context) {
    final connections = AppScope.of(context).connections;
    final paired = {for (final p in connections.pairings) p.deviceId: p};
    final devices = widget.device == null
        ? [
            for (final id in paired.keys)
              if (connections.state(id) != LinkState.removed) id,
          ]
        : [widget.device!];
    return AppScreen(
      title: L('等你处理', 'Needs you'),
      leading: RoundIconButton(
        icon: Icons.arrow_back,
        tooltip: L('返回概览', 'Back to overview'),
        onPressed: () => Navigator.pop(context),
      ),
      body: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(24, 36, 24, 24),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (devices.isEmpty) Text(L('没有已配对的电脑', 'No paired computers')),
            for (final id in devices) ...[
              if (paired.length > 1)
                Text(
                  paired[id]?.desktopName ?? '',
                  style: TextStyle(color: context.colors.textSecondary),
                ),
              _Check(
                key: ValueKey(id),
                device: id,
                finished: widget.finished,
                start: () => _start(id),
              ),
            ],
            TextButton(
              onPressed: () => Navigator.pop(context),
              child: Text(L('回到概览', 'Back to overview')),
            ),
          ],
        ),
      ),
    );
  }
}

class _Check extends StatefulWidget {
  const _Check({
    super.key,
    required this.device,
    required this.start,
    this.finished,
  });
  final String device;
  final Future<void> Function() start;
  final Triage? finished;

  @override
  State<_Check> createState() => _CheckState();
}

class _CheckState extends State<_Check> {
  LinkState? _state;
  bool _failed = false;
  bool _checked = false;
  int _generation = 0;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final state = AppScope.of(context).connections.state(widget.device);
    if (state == _state) return;
    _state = state;
    _generation++;
    _checked = false;
    _failed = false;
    if (state == LinkState.ready) _verify();
  }

  bool _current(int gen) =>
      mounted &&
      gen == _generation &&
      ModalRoute.of(context)?.isCurrent == true;

  Future<void> _verify() async {
    final gen = ++_generation;
    final lists = AppScope.read(context).lists;
    final data = await lists
        .verifySessions(widget.device)
        .catchError((Object _) => null);
    if (!_current(gen)) return;
    if (widget.finished == null &&
        data != null &&
        Triage.start(data.sessions) != null) {
      await widget.start();
      if (!_current(gen)) return;
    }
    setState(() {
      _failed = data == null;
      _checked = data != null;
    });
  }

  @override
  Widget build(BuildContext context) {
    final services = AppScope.of(context);
    final c = context.colors;
    final device = widget.device;
    return ListenableBuilder(
      listenable: services.lists,
      builder: (context, _) {
        final data = services.lists.get(device);
        final batch = Triage.start(data.sessions);
        final remaining = batch?.ids.length ?? 0;
        final summary = widget.finished?.summary(data.sessions) ?? '';
        final offline = _state != LinkState.ready;
        final title = !_checked
            ? (offline || _failed
                  ? L('待办还没核对', 'Tasks not verified')
                  : L('正在核对待办…', 'Checking tasks…'))
            : remaining > 0
            ? L(
                '仍有 $remaining 个会话待处理',
                remaining == 1
                    ? '1 conversation still needs you'
                    : '$remaining conversations still need you',
              )
            : data.limited
            ? L('最近的会话没有待办', 'No pending tasks in recent conversations')
            : widget.finished == null
            ? L('当前没有待办', 'No pending tasks')
            : L('都处理完了', 'All caught up');
        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (offline)
              StateBanner(deviceId: device, state: _state)
            else if (!_failed && !_checked)
              const LinearProgressIndicator(),
            const SizedBox(height: 16),
            Text(
              title,
              style: TextStyle(
                fontSize: Fs.section,
                color: c.text,
                fontWeight: FontWeight.w600,
              ),
            ),
            if (_checked && summary.isNotEmpty)
              Padding(
                padding: const EdgeInsets.only(top: 10),
                child: Text(
                  summary,
                  style: TextStyle(fontSize: Fs.ui, color: c.textSecondary),
                ),
              ),
            if (_checked && data.limited)
              Text(
                L(
                  '只核对了最近的 200 个会话',
                  'Only the latest 200 conversations were checked',
                ),
              ),
            const SizedBox(height: 24),
            if (_failed && !offline)
              FilledButton(
                onPressed: () {
                  setState(() => _failed = false);
                  _verify();
                },
                child: Text(L('重新核对', 'Check again')),
              ),
            if (_checked && batch != null)
              FilledButton(
                onPressed: widget.start,
                child: Text(L('返回处理', 'Review remaining tasks')),
              ),
          ],
        );
      },
    );
  }
}
