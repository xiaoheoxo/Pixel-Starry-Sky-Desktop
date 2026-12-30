// 通知权限、测试和后台连接（docs/mobile-app.md §30）。保活开关、系统受理和电脑在线分别显示。
import 'package:flutter/foundation.dart' show defaultTargetPlatform;
import 'package:material_ui/material_ui.dart';

import '../../app/background.dart';
import '../../app/scope.dart';
import '../../i18n/i18n.dart';
import '../../platform/notifier.dart';
import '../../ui/theme/tokens.dart';
import '../../ui/theme/type.dart';
import '../../ui/widgets.dart';
import '../pairing/texts.dart';

class AlertsSection extends StatefulWidget {
  const AlertsSection({super.key});

  @override
  State<AlertsSection> createState() => _AlertsSectionState();
}

class _AlertsSectionState extends State<AlertsSection>
    with WidgetsBindingObserver {
  NotifyPermission? _permission;
  bool _busy = false;
  int _check = 0;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _refresh();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) _refresh();
  }

  Future<void> _refresh() async {
    final check = ++_check;
    final notifier = AppScope.read(context).notifier;
    var permission = NotifyPermission.unknown;
    try {
      permission = await notifier.permission();
    } catch (_) {}
    if (mounted && check == _check) setState(() => _permission = permission);
  }

  String get _hint => switch (_permission) {
    null => L('正在检查…', 'Checking…'),
    NotifyPermission.allowed => L('已允许', 'Allowed'),
    NotifyPermission.denied => L(
      '未允许，点此申请权限',
      'Off. Tap to request permission',
    ),
    NotifyPermission.channelBlocked => L(
      '已允许，但「任务提醒」已关闭。点此打开系统设置。',
      'Allowed, but Task alerts are off. Tap for system settings.',
    ),
    NotifyPermission.unknown => L('无法读取，点此重试', 'Unavailable. Tap to retry'),
  };

  Future<void> _act({required bool test}) async {
    if (_busy) return;
    final notifier = AppScope.read(context).notifier;
    setState(() => _busy = true);
    String? message;
    try {
      if (!test && _permission == NotifyPermission.denied) {
        await notifier.requestPermission();
        if (!mounted) return;
      }
      await _refresh();
      if (!mounted) return;
      if (_permission == NotifyPermission.denied ||
          _permission == NotifyPermission.channelBlocked) {
        if (!test && await notifier.openSettings()) return;
        message = _permission == NotifyPermission.channelBlocked
            ? L('请在系统设置中开启「任务提醒」。', 'Turn on Task alerts in system settings.')
            : L(
                '请在手机系统设置中允许像素星空发送通知。',
                'Allow notifications for PixelSky in system settings.',
              );
      } else if (_permission != NotifyPermission.allowed) {
        message = L('无法读取通知权限，请重试。', 'Could not check permission. Try again.');
      } else if (test) {
        await notifier.showTest();
        message = L(
          '已提交给系统，请查看通知中心。没收到时请检查勿扰模式和通知设置。',
          'Sent to the system. Check Notification Center, Do Not Disturb and alert settings.',
        );
      }
    } catch (_) {
      message = test
          ? L('测试通知发送失败，请重试。', 'Could not send the test. Try again.')
          : L(
              '无法申请通知权限，请检查系统设置。',
              'Could not request permission. Check system settings.',
            );
    } finally {
      if (mounted) setState(() => _busy = false);
    }
    if (mounted && message != null) {
      ScaffoldMessenger.of(context)
        ..hideCurrentSnackBar()
        ..showSnackBar(SnackBar(content: Text(message)));
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppScope.of(context);
    final c = context.colors;
    final android = defaultTargetPlatform == TargetPlatform.android;
    return ListenableBuilder(
      listenable: Listenable.merge([s.watcher, s.settings]),
      builder: (context, _) {
        final active = s.connections.active;
        final state = active == null
            ? null
            : s.watcher.lastConnection(active.deviceId);
        final allowed = _permission == NotifyPermission.allowed;
        return Section(
          title: L('提醒', 'Alerts'),
          children: [
            ListRow(
              leading: Icon(Icons.notifications_outlined, color: c.textMuted),
              title: L('系统通知权限', 'Notification permission'),
              subtitle: _hint,
              trailing: allowed
                  ? Icon(Icons.check, color: c.statusOnline)
                  : null,
              onTap: allowed || _busy || _permission == null
                  ? null
                  : () => _act(test: false),
            ),
            ListRow(
              leading: Icon(Icons.send_outlined, color: c.textMuted),
              title: L('发送测试通知', 'Send test notification'),
              subtitle: L(
                '仅在本机测试，不含项目内容',
                'On this phone only, without project details',
              ),
              onTap: _busy ? null : () => _act(test: true),
            ),
            if (android)
              SwitchListTile(
                value: s.settings.keepAlive,
                onChanged: s.settings.setKeepAlive,
                title: Text(
                  L('切到后台时保持连接', 'Stay connected in the background'),
                  style: TextStyle(fontSize: Fs.prose, color: c.text),
                ),
                subtitle: Text(
                  L(
                    '开启后会显示常驻通知。App 被系统关闭或电脑断线后，提醒会停止。',
                    'Shows an ongoing notification. Alerts stop if the app is terminated or the computer disconnects.',
                  ),
                  style: TextStyle(fontSize: Fs.meta, color: c.textMuted),
                ),
              ),
            ListRow(
              leading: Icon(Icons.settings_backup_restore, color: c.textMuted),
              title: L('后台服务', 'Background service'),
              subtitle: android
                  ? _lastStartText(s.watcher.lastStart)
                  : L(
                      'iOS 会暂停后台连接。回到 App 后重新连接，暂停期间收不到本机提醒。',
                      'iOS suspends the app and local alerts in the background. Reconnects when you return.',
                    ),
            ),
            if (active != null)
              ListRow(
                leading: Icon(Icons.computer, color: c.textMuted),
                title: L(
                  '上次后台连接 · ${active.desktopName}',
                  'Last background connection · ${active.desktopName}',
                ),
                subtitle: state == null
                    ? L('暂无记录', 'No record yet')
                    : linkStateText(state) ?? L('已连接', 'Connected'),
              ),
          ],
        );
      },
    );
  }
}

String _lastStartText(BackgroundStart status) => switch (status) {
  BackgroundStart.none => L('本次打开后尚未切到后台', 'Not backgrounded since launch'),
  BackgroundStart.unpaired => L('上次没有已配对的电脑', 'No paired computer last time'),
  BackgroundStart.disabled => L('上次未开启保持连接', 'Switched off last time'),
  BackgroundStart.starting => L('正在请求启动…', 'Requesting startup…'),
  BackgroundStart.started => L(
    '上次切到后台时系统已接受启动请求',
    'System accepted the last start request',
  ),
  BackgroundStart.failed => L(
    '上次启动失败，请查看日志',
    'Last start failed. Check the log',
  ),
};
