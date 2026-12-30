// 模拟系统通知插件的 MethodChannel，不往设备发通知。
import 'dart:async';

import 'package:flutter/services.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pixelsky_app/data/notify.dart';
import 'package:pixelsky_app/platform/notifier.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  AndroidFlutterLocalNotificationsPlugin.registerWith();
  const channel = MethodChannel('dexterous.com/flutter/local_notifications');
  final messenger =
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
  const target = NotifyTarget(
    device: 'pc',
    session: 'secret',
    request: 'cmd',
    waiting: true,
  );
  const waiting = NotifyPayload(
    NotifyKind.waiting,
    1,
    'secret',
    approval: QuickApproval(
      requestId: 'cmd',
      title: '运行命令',
      sessionTitle: '项目名',
    ),
  );
  final shown = <Map>[];
  final services = <String>[];
  late Map<String, Object?> launch;
  late Completer<bool> started;

  setUp(() {
    launch = {
      'notificationId': NotificationIds().id('pc', NotifyKind.waiting),
      'payload': target.encode(),
      'notificationResponseType':
          NotificationResponseType.selectedNotification.index,
    };
    shown.clear();
    services.clear();
    started = Completer<bool>();
    messenger.setMockMethodCallHandler(channel, (call) async {
      switch (call.method) {
        case 'initialize':
        case 'areNotificationsEnabled':
        case 'openAppNotificationSettings':
          return true;
        case 'getNotificationChannels':
          return [
            {
              'id': 'alerts',
              'name': '提醒',
              'showBadge': true,
              'importance': Importance.none.value,
              'bypassDnd': false,
              'playSound': false,
              'enableLights': false,
              'enableVibration': false,
              'ledColor': 0,
            },
          ];
        case 'getNotificationAppLaunchDetails':
          return {
            'notificationLaunchedApp': true,
            'notificationResponse': launch,
          };
        case 'show':
          shown.add(call.arguments as Map);
          return null;
        case 'startForegroundService':
          services.add('start');
          await started.future;
          return null;
        case 'stopForegroundService':
          services.add('stop');
          return null;
        default:
          throw UnimplementedError(call.method);
      }
    });
  });
  tearDown(() => messenger.setMockMethodCallHandler(channel, null));

  test('系统总权限已开但任务通道关闭，能打开系统通知设置', () async {
    final n = LocalNotifier();
    expect(await n.permission(), NotifyPermission.channelBlocked);
    expect(await n.openSettings(), isTrue);
    expect(shown, isEmpty);
  });

  test('各设备、种类和快捷结果的 id 不冲突，重启和同类再发沿用原 id', () {
    // 这两个设备的初始编号相同。
    const devices = ['device-163', 'device-21900'];
    final ids = NotificationIds()..reserve(devices);
    final restart = NotificationIds()..reserve(devices);
    final all = {1, NotificationIds.test};
    for (final d in devices) {
      for (final kind in [...NotifyKind.values, null]) {
        final id = ids.id(d, kind);
        expect(id * 16 + 1, lessThanOrEqualTo(0x7fffffff));
        expect(all.add(id), isTrue);
        expect(restart.id(d, kind), id);
      }
    }
  });

  test('两台电脑同名会话各有入口，同一台更新原通知。测试通知无项目、目标或按钮', () async {
    final n = LocalNotifier()..setDevices({'pc': '家里', 'work': '办公室'});
    await n.show(waiting, 'pc', unlockFirst: true);
    await n.show(waiting, 'work');
    await n.show(waiting, 'pc');
    await n.showResult('已允许', 'pc');
    await n.showResult('已拒绝', 'work');
    await n.showTest();
    expect(shown.map((m) => m['id']).toSet(), hasLength(5));
    expect(shown.first['id'], shown[2]['id']);
    expect(shown.first['title'], '家里 · 项目名');
    expect(shown[1]['title'], '办公室 · 项目名');
    expect(shown.first['payload'], target.encode());
    expect(NotifyTarget.decode(shown[1]['payload'])!.device, 'work');
    expect(
      (shown.first['platformSpecifics']['actions'] as List)
          .first['showsUserInterface'],
      isTrue,
    );
    expect(shown.last['id'], NotificationIds.test);
    expect(shown.last['title'], '像素星空');
    expect(shown.last['body'], '这是一条测试通知。');
    expect(shown.last['payload'], isEmpty);
    expect(shown.last['platformSpecifics']['actions'], anyOf(isNull, isEmpty));
  });

  for (final action in [null, notifyAllow, notifyDeny, 'unknown']) {
    test('冷启动时只派发明确的审批动作一次 · $action', () async {
      final n = LocalNotifier();
      final answers = <NotifyAnswer>[];
      final sub = n.answers.listen(answers.add);
      addTearDown(sub.cancel);
      // 即便 payload 含审批标识，普通点击也只能定位。
      if (action != null) {
        launch['notificationResponseType'] =
            NotificationResponseType.selectedNotificationAction.index;
        launch['actionId'] = action;
      }
      final first = await n.launchTarget();
      expect(await n.launchTarget(), isNull);
      await pumpEventQueue();
      expect(first?.encode(), action == null ? target.encode() : null);
      if (action == notifyAllow || action == notifyDeny) {
        expect(answers.single.allow, action == notifyAllow);
        expect(answers.single.target.encode(), target.encode());
      } else {
        expect(answers, isEmpty);
      }
    });
  }

  test('切到后台又立即回来，等启动完成再关服务', () async {
    final n = LocalNotifier();
    final start = n.keepAlive('电脑');
    final stop = n.keepAlive(null);
    await pumpEventQueue();
    expect(services, ['start']);
    started.complete(true);
    expect(await start, isTrue);
    expect(await stop, isFalse);
    expect(services, ['start', 'stop']);
  });
}
