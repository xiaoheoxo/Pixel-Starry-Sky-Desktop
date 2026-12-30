// 系统通知（flutter_local_notifications）：本机提醒、点通知回到 App、安卓后台保持连接的前台服务通知。
// 平台相关的都在这一个文件；界面和规则只用 Notifier 接口（测试里换成假的）。
// 通知上的「允许 / 拒绝」（§15.7）：按钮在后台 isolate 里回调，经 IsolateNameServer 的端口转给主 isolate
// （连接在那边）；App 被关掉了就换成一条点开处理的通知。
import 'dart:async';
import 'dart:isolate';
import 'dart:ui' show IsolateNameServer;

import 'package:flutter/foundation.dart'
    show TargetPlatform, defaultTargetPlatform;
import 'package:flutter_local_notifications/flutter_local_notifications.dart';

import '../data/notify.dart';
import '../i18n/i18n.dart';

enum NotifyPermission { allowed, denied, channelBlocked, unknown }

abstract interface class Notifier {
  /// 点了通知（App 开着时）
  Stream<NotifyTarget> get taps;

  /// 在通知上点了「允许」或「拒绝」
  Stream<NotifyAnswer> get answers;

  /// 冷启动时是不是点通知打开的
  Future<NotifyTarget?> launchTarget();

  /// 要通知权限（安卓 13+、iOS）；返回给没给
  Future<bool> requestPermission();

  /// 现在能不能弹通知
  Future<NotifyPermission> permission();

  /// 打开本应用的系统通知设置
  Future<bool> openSettings();

  /// 手机本机的测试通知，不附带会话、配对信息或按钮
  Future<void> showTest();

  /// 只用配对名称区分提醒，不在标题里显示设备 id
  void setDevices(Map<String, String> names);

  /// unlockFirst：开了面容 / 指纹锁时，通知上的按钮先打开 App 解锁再处理
  Future<void> show(
    NotifyPayload payload,
    String device, {
    bool unlockFirst = false,
  });

  /// 处理完通知上的审批后显示的一行结果（几秒后消失）
  Future<void> showResult(String text, String device);

  /// 安卓：前台服务保持连接（通知栏常驻一条）；别的平台什么都不做。返回这次开没开成（关掉、别的平台为 false）
  Future<bool> keepAlive(String? text);
}

class NoopNotifier implements Notifier {
  @override
  Stream<NotifyTarget> get taps => const Stream.empty();
  @override
  Stream<NotifyAnswer> get answers => const Stream.empty();
  @override
  Future<NotifyTarget?> launchTarget() async => null;
  @override
  Future<bool> requestPermission() async => false;
  @override
  Future<NotifyPermission> permission() async => NotifyPermission.denied;
  @override
  Future<bool> openSettings() async => false;
  @override
  Future<void> showTest() async {}
  @override
  void setDevices(Map<String, String> names) {}
  @override
  Future<void> show(
    NotifyPayload payload,
    String device, {
    bool unlockFirst = false,
  }) async {}
  @override
  Future<void> showResult(String text, String device) async {}
  @override
  Future<bool> keepAlive(String? text) async => false;
}

/// 主 isolate 收通知按钮的端口名
const _answerPort = 'pixelsky.notify.answer';

/// Android 点击和按钮的 PendingIntent 也靠数字 id 区分，单用 tag 会串电脑。
/// 设备用稳定编号，碰撞时在已配对设备中顺延。低三位留给种类和答复结果。
/// 插件给按钮分配 id * 16，整体保持在正的 32 位整数范围，避开旧版的 1~16。
class NotificationIds {
  final _slots = <String, int>{};
  static const test = 17;

  int _allocate(String device) {
    var hash = 0x811c9dc5;
    for (final unit in device.codeUnits) {
      hash = ((hash ^ unit) * 0x01000193) & 0xffffffff;
    }
    const limit = 0x1000000 - 4;
    var slot = 4 + hash % limit;
    while (_slots.containsValue(slot)) {
      slot = slot == limit + 3 ? 4 : slot + 1;
    }
    return slot;
  }

  void reserve(Iterable<String> devices) {
    _slots.removeWhere((id, _) => !devices.contains(id));
    for (final id in devices) {
      _slots.putIfAbsent(id, () => _allocate(id));
    }
  }

  int id(String device, NotifyKind? kind) {
    final slot = _slots.putIfAbsent(device, () => _allocate(device));
    return slot * 8 +
        switch (kind) {
          NotifyKind.waiting => 0,
          NotifyKind.failed => 1,
          NotifyKind.completed => 2,
          NotifyKind.team => 3,
          NotifyKind.channel => 4,
          null => 5, // 快捷答复的结果
        };
  }
}

/// 通知按钮在后台 isolate 里的回调（不打开界面时）：转给主 isolate；主 isolate 不在了（App 被关掉）
/// 换成一条点开处理的通知
@pragma('vm:entry-point')
void notifyActionInBackground(NotificationResponse r) {
  if (r.actionId != notifyAllow && r.actionId != notifyDeny) return;
  final port = IsolateNameServer.lookupPortByName(_answerPort);
  if (port != null) {
    port.send([r.actionId, r.payload]);
    return;
  }
  final target = NotifyTarget.decode(r.payload);
  if (target == null) return;
  final plugin = FlutterLocalNotificationsPlugin();
  plugin
      .initialize(settings: LocalNotifier._settings)
      .then(
        (_) => plugin.show(
          id: r.id ?? NotificationIds().id(target.device, NotifyKind.waiting),
          title: L('像素星空', 'PixelSky'),
          body: L('App 已经关了，点开处理', 'The app was closed — tap to respond'),
          notificationDetails: NotificationDetails(
            android: LocalNotifier._alertDetails(),
          ),
          payload: r.payload,
        ),
      )
      .catchError((Object _) {});
}

class LocalNotifier implements Notifier {
  final _plugin = FlutterLocalNotificationsPlugin();
  final _taps = StreamController<NotifyTarget>.broadcast();
  final _answers = StreamController<NotifyAnswer>.broadcast();
  ReceivePort? _port;
  bool _ready = false;
  bool _service = false;
  Future<void> _serviceChange = Future.value();
  bool _launchRead = false;
  final _ids = NotificationIds();
  Map<String, String> _names = const {};

  @override
  void setDevices(Map<String, String> names) {
    _ids.reserve(names.keys);
    _names = names;
  }

  String _title(String device, [String? session]) {
    final name = _names[device];
    return [
      if (name != null && name.isNotEmpty) name,
      if (session != null && session.isNotEmpty)
        session
      else if (name == null || name.isEmpty)
        L('像素星空', 'PixelSky'),
    ].join(' · ');
  }

  static const _alerts = 'alerts';
  static const _connection = 'connection';
  bool get _isAndroid => defaultTargetPlatform == TargetPlatform.android;

  /// 前台服务通知的 id（不能是 0）
  static const _serviceId = 1;

  static const _settings = InitializationSettings(
    // 白色剪影的小图标（res/drawable/ic_stat_pixelsky.xml）；用应用图标会显示成一块灰方块
    android: AndroidInitializationSettings('@drawable/ic_stat_pixelsky'),
    iOS: DarwinInitializationSettings(
      requestAlertPermission: false,
      requestBadgePermission: false,
      requestSoundPermission: false,
    ),
  );

  /// private：带审批内容的通知在锁屏上不显示正文
  static AndroidNotificationDetails _alertDetails({
    List<AndroidNotificationAction>? actions,
    bool private = false,
    Duration? timeoutAfter,
  }) => AndroidNotificationDetails(
    _alerts,
    L('任务提醒', 'Task alerts'),
    channelDescription: L(
      '任务等你处理、完成、出错时提醒',
      'When a task needs you, finishes, or fails',
    ),
    importance: Importance.high,
    priority: Priority.high,
    actions: actions,
    visibility: private ? NotificationVisibility.private : null,
    timeoutAfter: timeoutAfter?.inMilliseconds,
  );

  Future<void> init() async {
    if (_ready) return;
    _listenAnswers();
    await _plugin.initialize(
      settings: _settings,
      onDidReceiveNotificationResponse: _onResponse,
      onDidReceiveBackgroundNotificationResponse: notifyActionInBackground,
    );
    _ready = true;
  }

  /// 冷启动和 App 已打开时走同一条检查。只认系统给的按钮，不从 payload 推断允许或拒绝。
  NotifyTarget? _readResponse(NotificationResponse r) {
    final t = NotifyTarget.decode(r.payload);
    if (t == null) return null;
    if (r.notificationResponseType ==
        NotificationResponseType.selectedNotificationAction) {
      _answer(t, r.actionId);
      return null;
    }
    return t;
  }

  void _onResponse(NotificationResponse r) {
    // 新 Intent 已经交给这里，插件读取启动参数时也可能拿到同一个 Intent。
    _launchRead = true;
    final target = _readResponse(r);
    if (target != null) _taps.add(target);
  }

  void _answer(NotifyTarget t, Object? id) {
    if (!t.waiting ||
        t.session == null ||
        t.request == null ||
        t.inbox ||
        t.channel != null ||
        (id != notifyAllow && id != notifyDeny)) {
      return;
    }
    _answers.add((target: t, allow: id == notifyAllow));
  }

  void _listenAnswers() {
    if (!_isAndroid || _port != null) return;
    final port = _port = ReceivePort();
    IsolateNameServer.removePortNameMapping(_answerPort);
    IsolateNameServer.registerPortWithName(port.sendPort, _answerPort);
    port.listen((m) {
      if (m is! List || m.length != 2) return;
      final id = m[0], raw = m[1];
      final t = NotifyTarget.decode(raw is String ? raw : null);
      if (t != null) _answer(t, id);
    });
  }

  AndroidFlutterLocalNotificationsPlugin? get _android => _plugin
      .resolvePlatformSpecificImplementation<
        AndroidFlutterLocalNotificationsPlugin
      >();

  @override
  Stream<NotifyTarget> get taps => _taps.stream;

  @override
  Stream<NotifyAnswer> get answers => _answers.stream;

  @override
  Future<NotifyTarget?> launchTarget() async {
    await init();
    if (_launchRead) return null;
    final d = await _plugin.getNotificationAppLaunchDetails();
    if (_launchRead || d?.didNotificationLaunchApp != true) return null;
    _launchRead = true;
    final r = d!.notificationResponse;
    return r == null ? null : _readResponse(r);
  }

  @override
  Future<bool> requestPermission() async {
    await init();
    if (_isAndroid) {
      return await _android?.requestNotificationsPermission() ?? false;
    }
    final ios = _plugin
        .resolvePlatformSpecificImplementation<
          IOSFlutterLocalNotificationsPlugin
        >();
    return await ios?.requestPermissions(alert: true, sound: true) ?? false;
  }

  @override
  Future<NotifyPermission> permission() async {
    await init();
    final bool? enabled;
    if (_isAndroid) {
      enabled = await _android?.areNotificationsEnabled();
      if (enabled == true) {
        final channels = await _android?.getNotificationChannels();
        if (channels != null &&
            channels.any(
              (c) => c.id == _alerts && c.importance == Importance.none,
            )) {
          return NotifyPermission.channelBlocked;
        }
      }
    } else {
      final ios = _plugin
          .resolvePlatformSpecificImplementation<
            IOSFlutterLocalNotificationsPlugin
          >();
      final p = await ios?.checkPermissions();
      enabled = p?.isEnabled;
    }
    return switch (enabled) {
      true => NotifyPermission.allowed,
      false => NotifyPermission.denied,
      null => NotifyPermission.unknown,
    };
  }

  @override
  Future<bool> openSettings() async =>
      await _plugin.openAppNotificationSettings() ?? false;

  @override
  Future<void> showTest() async {
    await init();
    await _plugin.show(
      id: NotificationIds.test,
      title: L('像素星空', 'PixelSky'),
      body: L('这是一条测试通知。', 'This is a test notification.'),
      notificationDetails: NotificationDetails(
        android: _alertDetails(),
        iOS: const DarwinNotificationDetails(),
      ),
    );
  }

  @override
  Future<void> show(
    NotifyPayload payload,
    String device, {
    bool unlockFirst = false,
  }) async {
    await init();
    // 审批按钮只在安卓上有（iOS 要注册通知类别，等 A3b 的系统推送一起做）
    final a = _isAndroid ? payload.approval : null;
    await _plugin.show(
      id: _ids.id(device, payload.kind),
      title: _title(device, a?.sessionTitle),
      body: a?.text ?? notifyText(payload.kind, payload.count),
      notificationDetails: NotificationDetails(
        android: a == null
            ? _alertDetails()
            : _alertDetails(
                private: true,
                actions: [
                  AndroidNotificationAction(
                    notifyDeny,
                    L('拒绝', 'Deny'),
                    showsUserInterface: unlockFirst,
                  ),
                  AndroidNotificationAction(
                    notifyAllow,
                    L('允许', 'Allow'),
                    showsUserInterface: unlockFirst,
                  ),
                ],
              ),
        iOS: const DarwinNotificationDetails(),
      ),
      payload: NotifyTarget(
        device: device,
        session: payload.session,
        waiting: payload.kind == NotifyKind.waiting,
        request: payload.approval?.requestId,
        inbox: payload.kind == NotifyKind.team,
        channel: payload.kind == NotifyKind.channel
            ? (payload.channel ?? '')
            : null,
      ).encode(),
    );
  }

  @override
  Future<void> showResult(String text, String device) async {
    if (!_isAndroid) return;
    await init();
    await _plugin.show(
      id: _ids.id(device, null),
      title: _title(device),
      body: text,
      notificationDetails: NotificationDetails(
        android: _alertDetails(
          private: true,
          timeoutAfter: const Duration(seconds: 3),
        ),
      ),
    );
  }

  @override
  Future<bool> keepAlive(String? text) {
    // 刚发出启动请求就回到前台时，先等启动结束再停，不能留下常驻通知。
    final next = _serviceChange.then((_) => _setService(text));
    _serviceChange = next.then<void>((_) {}, onError: (Object _) {});
    return next;
  }

  Future<bool> _setService(String? text) async {
    if (!_isAndroid) return false;
    await init();
    final android = _android;
    if (android == null) {
      if (text == null) return false;
      throw StateError('通知插件没初始化');
    }
    if (text == null) {
      if (_service) await android.stopForegroundService();
      _service = false;
      return false;
    }
    await android.startForegroundService(
      id: _serviceId,
      title: L('像素星空', 'PixelSky'),
      body: text,
      notificationDetails: AndroidNotificationDetails(
        _connection,
        L('保持连接', 'Stay connected'),
        channelDescription: L(
          '切到后台时保持和电脑的连接',
          'Keeps the connection to your computer in the background',
        ),
        importance: Importance.low,
        priority: Priority.low,
        ongoing: true,
        showWhen: false,
      ),
      foregroundServiceTypes: {
        AndroidServiceForegroundType.foregroundServiceTypeRemoteMessaging,
      },
    );
    _service = true;
    return true;
  }
}
