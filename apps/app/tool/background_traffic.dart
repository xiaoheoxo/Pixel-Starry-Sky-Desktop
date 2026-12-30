// 在 apps/app 执行 flutter test --no-pub -r expanded tool/background_traffic.dart
// 真时钟 5 分钟。加 --dart-define=TRAFFIC_SMOKE=true 缩短到 20 秒，仅用于检查实验本身。
// 加 --dart-define=TRAFFIC_MERGED=true 模拟宿主把同一块输出的 4 段合成一个增量，正文相同。
// 不启动界面、不接真机或外部电脑。记录到通知接口的提醒和控制器可操作耗时。
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart' show Listenable;
import 'package:flutter_test/flutter_test.dart';
import 'package:pixelsky_app/app/background.dart';
import 'package:pixelsky_app/app/settings.dart';
import 'package:pixelsky_app/connection/connections.dart';
import 'package:pixelsky_app/connection/pairing.dart';
import 'package:pixelsky_app/connection/socket.dart';
import 'package:pixelsky_app/connection/storage.dart';
import 'package:pixelsky_app/data/actions.dart';
import 'package:pixelsky_app/data/desktop_lists.dart';
import 'package:pixelsky_app/data/notify.dart';
import 'package:pixelsky_app/data/session_controller.dart';
import 'package:pixelsky_app/link/link.dart';
import 'package:pixelsky_app/platform/notifier.dart';
import 'package:pixelsky_app/protocol/json.dart';

const _seconds = bool.fromEnvironment('TRAFFIC_SMOKE') ? 20 : 300;

enum _Mode { live, unwatch, release, app }

class _Notices extends NoopNotifier {
  final received = <String>[];

  @override
  Future<void> show(
    NotifyPayload payload,
    String device, {
    bool unlockFirst = false,
  }) async {
    received.add(
      '$device/${payload.kind.name}/${payload.session}/${payload.count}/${payload.approval?.requestId}',
    );
  }
}

class _Phone {
  _Phone(this.mode);
  final _Mode mode;
  final key = generateKeypair();
  final settings = AppSettings(persist: false);
  final notices = _Notices();
  late final Connections connections;
  late final DesktopLists lists;
  late final BackgroundWatcher watcher;
  SessionController? controller;
  final seqs = <int>{};
  int repeated = 0;
  String get id => mode.name;

  Future<void> connect(Json server) async {
    final pairing = Pairing(
      deviceId: id,
      token: id,
      desktopId: 'local',
      desktopName: '合成电脑',
      origin: 'http://127.0.0.1:${server['port']}',
      desktopKey: server['key'] as String,
      fingerprint: '',
      phoneKey: toBase64Url(key.privateKey),
      pairedAt: 0,
      status: PairingStatus.paired,
    );
    connections = Connections(
      store: MemoryPairingStore([pairing]),
      connect: connectRelay,
    );
    lists = DesktopLists(connections);
    watcher = BackgroundWatcher(notifier: notices, settings: settings)
      ..attach(connections, lists);
    connections.events.listen((e) {
      final data = obj(e.data);
      if (data['kind'] == 'session' &&
          data['sessionId'] == 's' &&
          !seqs.add(data['seq'] as int)) {
        repeated++;
      }
    });
    addTearDown(() {
      controller?.dispose();
      watcher.dispose();
      lists.dispose();
      connections.dispose();
      settings.dispose();
    });
    await connections.load();
    // 初始化并行请求列表和项目。两者都到齐再归零，否则项目回包偶尔算进前台翻页。
    await _waitFor(
      lists,
      () => lists.isCurrent(id) && lists.get(id).projects.isNotEmpty,
    );
    expect(lists.get(id).sessions, hasLength(3));
  }

  Future<void> _waitFor(Listenable source, bool Function() ready) async {
    final done = Completer<void>();
    void check() {
      if (!done.isCompleted && ready()) done.complete();
    }

    source.addListener(check);
    try {
      check();
      await done.future.timeout(const Duration(seconds: 10));
    } finally {
      source.removeListener(check);
    }
  }

  Future<void> review() async {
    final c = controller = SessionController(connections, id, 's');
    await _waitFor(c, () => c.synchronized);
    await readAll();
  }

  Future<void> readAll() async {
    final c = controller!;
    while (c.view.before != null) {
      final before = c.view.before;
      await c.loadOlder();
      expect(c.olderFailed, isFalse);
      expect(c.view.before, isNot(before));
    }
    expect(c.view.items.map((i) => i.id), [
      for (int i = 1; i <= 200; i++) ...[
        'u$i',
        't$i-1',
        't$i-2',
        't$i-3',
        'a$i',
      ],
    ]);
    expect(c.view.items.where((i) => i.kind == 'tool'), hasLength(600));
  }

  Future<void> hide() async {
    connections.setForeground(false);
    watcher.setForeground(false, keepAliveText: keepAliveText(connections));
    if (mode == _Mode.app) {
      controller!.setVisible(false);
    } else if (mode == _Mode.release) {
      // 模拟最后一个读者离开；待办通知临时读页后会归还订阅。
      controller!.dispose();
      controller = null;
    } else if (mode == _Mode.unwatch) {
      // 只发 unwatch，控制器仍算读者，观察审批核对是否让订阅重新生效。
      await connections.link(id)!.call('unwatch', ['s']);
    }
  }

  Future<double> resume(int seq) async {
    final clock = Stopwatch()..start();
    watcher.setForeground(true);
    connections.setForeground(true);
    final c = controller ??= SessionController(connections, id, 's');
    if (mode == _Mode.app) c.setVisible(true);
    final actions = SessionActions(
      connections,
      id,
      's',
      synchronized: () => c.synchronized,
    );
    expect(actions.canAct, isFalse);
    await _waitFor(c, () => actions.canAct && c.view.seq == seq);
    clock.stop();
    return clock.elapsedMicroseconds / 1000;
  }

  Future<void> verify(int seq, int deltas) async {
    final c = controller!;
    await _waitFor(c, () => c.view.seq == seq);
    expect(c.view.snapshot?['state'], 'idle');
    expect(c.view.snapshot?['pending'], isEmpty);
    expect(
      c.view.items.last.text,
      '第 200 组共 60 项通过。${[for (var i = 1; i <= deltas; i++) '第 $i 项通过。'].join()}',
    );
    expect(repeated, 0);
    await readAll();
    expect(notices.received, [
      '$id/waiting/s/1/r1',
      '$id/failed/fail/1/null',
      '$id/completed/done/1/null',
    ]);
  }
}

void main() {
  test('同一段真实时长的推送，比较持续订阅、仅 unwatch、释放读者和 App 实际策略', () async {
    final phones = _Mode.values.map(_Phone.new).toList();
    final process = await Process.start('node', [
      '../../scripts/app-interop/background.mjs',
      '$_seconds',
      for (final phone in phones) toBase64Url(phone.key.publicKey),
      if (const bool.fromEnvironment('TRAFFIC_MERGED')) '--merged',
    ]);
    process.stderr.listen(stderr.add);
    final lines = StreamIterator(
      process.stdout.transform(utf8.decoder).transform(const LineSplitter()),
    );
    addTearDown(() async {
      await process.stdin.close();
      await lines.cancel();
      expect(
        await process.exitCode.timeout(
          const Duration(seconds: 2),
          onTimeout: () {
            process.kill();
            return -1;
          },
        ),
        0,
      );
    });
    Future<Json> read([String? command]) async {
      if (command != null) process.stdin.writeln(command);
      if (!await lines.moveNext()) fail('本地网关已退出');
      return obj(jsonDecode(lines.current));
    }

    final server = await read();
    await Future.wait(phones.map((p) => p.connect(server)));
    await read('measure'); // 排除握手和初始列表。
    await Future.wait(phones.map((p) => p.review()));
    final review = await read('measure');
    stdout.writeln('前台回看 ${jsonEncode(review)}');
    await Future.wait(phones.map((p) => p.hide()));
    final stream = await read('stream');
    final seq = stream['seq'] as int;
    final live = phones.singleWhere((p) => p.mode == _Mode.live);
    await live._waitFor(
      live.controller!,
      () => live.controller!.view.seq == seq,
    );
    final background = await read('measure');
    stdout.writeln('后台 ${jsonEncode(stream)} ${jsonEncode(background)}');
    for (final p in phones) {
      stdout.writeln(
        '${p.id} 收到 ${p.seqs.length} 个会话事件，重复 ${p.repeated}，提醒 ${p.notices.received}',
      );
    }
    expect(live.seqs, hasLength(seq - 1000));
    expect(phones.singleWhere((p) => p.mode == _Mode.release).seqs, isEmpty);
    final app = phones.singleWhere((p) => p.mode == _Mode.app);
    expect(app.seqs, isNotEmpty);
    expect(app.seqs.length, lessThan(live.seqs.length));
    expect(app.controller!.synchronized, isFalse);
    // 依次唤醒，避免客户端的尾页解压争用同一 Dart 线程。
    for (final p in phones) {
      stdout.writeln('${p.id} 恢复到可操作 ${await p.resume(seq)} ms');
    }
    final resume = await read('measure');
    stdout.writeln('回前台 ${jsonEncode(resume)}');
    for (final p in phones) {
      expect(obj(resume[p.id])['tails'], 1);
      expect(obj(resume[p.id])['lists'], 1);
    }
    final end = await read('finish');
    await Future.wait(
      phones.map((p) => p.verify(end['seq'] as int, stream['deltas'] as int)),
    );
    stdout.writeln('回前台后另行上翻重读 ${jsonEncode(await read("measure"))}');
    stdout.writeln('四组恢复后继续收事件，重读历史逐条核对 ID，核对末条全文，无缺失或重复。');
  }, timeout: const Timeout(Duration(minutes: 7)));
}
