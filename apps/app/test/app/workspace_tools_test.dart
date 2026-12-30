import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:pixelsky_app/app/background.dart';
import 'package:pixelsky_app/app/scope.dart';
import 'package:pixelsky_app/app/settings.dart';
import 'package:pixelsky_app/connection/connections.dart';
import 'package:pixelsky_app/connection/desktop_link.dart';
import 'package:pixelsky_app/connection/pair.dart';
import 'package:pixelsky_app/connection/pairing.dart';
import 'package:pixelsky_app/data/desktop_lists.dart';
import 'package:pixelsky_app/data/tasks.dart';
import 'package:pixelsky_app/data/tools.dart';
import 'package:pixelsky_app/features/session/items.dart' show DiffView;
import 'package:pixelsky_app/features/tools/common.dart';
import 'package:pixelsky_app/features/tools/tools.dart';
import 'package:pixelsky_app/i18n/i18n.dart';
import 'package:pixelsky_app/platform/notifier.dart';
import 'package:pixelsky_app/protocol/json.dart';
import 'package:pixelsky_app/ui/markdown.dart';
import 'package:pixelsky_app/ui/theme/theme.dart';

void main() {
  final fullList = List<Json>.generate(
    200,
    (i) => {
      'record': {'id': 'other$i', 'projectId': 'p'},
      'state': 'idle',
    },
  );

  testWidgets('会话掉出最近 200 条时，Git 和详情共享核对，写入前再次核对', (t) async {
    final c = await _open(t, ToolId.git);
    await _tap(t, 'same.txt');
    final before = c.desktop.calls.length;
    final pending = c.desktop.delayed = Completer<Json>();
    c.sessions('d', fullList);
    c.sessions('d', fullList);
    await t.pump();
    expect(find.textContaining('正在向电脑核对'), findsOneWidget);
    expect(find.text('暂存这个文件'), findsNothing);
    expect(c.desktop.calls.length, before + 1);
    c.desktop.delayed = null;
    pending.complete({
      'workspace': {'path': '/project', 'copyId': 'c'},
      'result': {'repo': true, 'branch': 'main'},
    });
    await t.pumpAndSettle();
    c.sessions('d', fullList);
    await t.pumpAndSettle();
    expect(c.desktop.calls.length, before + 1);
    expect(find.textContaining('正在向电脑核对'), findsNothing);
    c.desktop.gone = true;
    await _tap(t, '暂存这个文件');
    expect(c.desktop.calls.length, before + 2);
    expect(c.desktop.calls.last.$1, 'workspaceRead');
    expect(find.textContaining('已停止读取'), findsOneWidget);
    await t.tap(find.byTooltip('返回'));
    await t.pumpAndSettle();
    expect(find.textContaining('已停止读取'), findsOneWidget);
    expect(find.byType(TextField), findsNothing);
  });

  testWidgets('即使仍有 200 条，电脑已删除的会话也停止读取和写入', (t) async {
    final c = await _open(t, ToolId.git);
    c.desktop.gone = true;
    c.sessions('d', fullList);
    await t.pumpAndSettle();
    expect(c.desktop.calls.length, 2);
    expect(find.textContaining('已停止读取'), findsOneWidget);
    expect(find.byType(TextField), findsNothing);
    expect(find.byTooltip('刷新'), findsNothing);
  });

  testWidgets('旧版不能核对满 200 条时消失的会话，停止读写', (t) async {
    final c = await _open(t, ToolId.git, modern: false);
    c.sessions('d', fullList);
    await t.pumpAndSettle();
    expect(c.desktop.calls.length, 1);
    expect(find.textContaining('已停止读取'), findsOneWidget);
    expect(find.byType(TextField), findsNothing);
  });

  testWidgets('抽屉选择工具期间会话消失，也不把会话请求改成纯项目请求', (t) async {
    final c = await _open(t, ToolId.files);
    c.stream.add((
      deviceId: 'd',
      channel: 'engine:event',
      data: {
        'kind': 'projects',
        'projects': [
          {'id': 'p', 'name': '测试项目', 'path': '/project'},
        ],
      },
    ));
    c.sessions('d', [
      {
        'record': {'id': 's', 'projectId': 'p'},
        'state': 'idle',
      },
    ]);
    unawaited(
      showToolPicker(
        t.element(find.byType(WorkspaceBar)),
        'd',
        openSession: 's',
      ),
    );
    await t.pumpAndSettle();
    c.desktop.gone = true;
    c.sessions('d', []);
    await t.pumpAndSettle();
    await _tap(t, 'Git');
    expect(c.desktop.calls.last.$2.first, {'projectId': 'p', 'sessionId': 's'});
    expect(find.textContaining('已停止读取'), findsOneWidget);
    expect(find.byType(TextField), findsNothing);
  });

  testWidgets('两次就绪之间更换连接，丢弃旧请求并按新权限重读', (t) async {
    final c = await _open(t, ToolId.git);
    final stale = c.desktop.delayed = Completer<Json>();
    await t.tap(find.byTooltip('刷新'));
    await t.pump();
    c.desktop.delayed = null;
    c.change(LinkState.ready, access: 'view');
    stale.complete({
      'workspace': {'path': '/stale'},
      'result': {'repo': true},
    });
    await t.pumpAndSettle();
    expect(c.desktop.calls.length, 3);
    expect(find.text('/stale'), findsNothing);
    expect(find.text('/project'), findsOneWidget);
    expect(find.byType(TextField), findsNothing);
  });

  testWidgets('两个目录的同名文件分别打开，深入目录保留范围，删除会话停止读取', (t) async {
    final c = await _open(t, ToolId.files);
    expect(find.text('电脑 › Linux · 项目目录'), findsOneWidget);
    expect(find.text('/project'), findsOneWidget);
    expect(find.text('main'), findsOneWidget);
    Future<void> read(String content) async {
      await _tap(t, 'src');
      expect(find.text('查看会话副本'), findsNothing);
      await _tap(t, 'same.txt');
      expect(
        t.widget<ReplyMarkdown>(find.byType(ReplyMarkdown)).text,
        contains(content),
      );
    }

    await read('primary');
    for (var i = 0; i < 2; i++) {
      await t.tap(find.byTooltip('返回'));
      await t.pumpAndSettle();
    }
    await _tap(t, '查看会话副本');
    expect(find.text('电脑 › Linux · 会话副本 · 只读'), findsOneWidget);
    expect(find.text('/copy'), findsOneWidget);
    expect(find.text('feature'), findsOneWidget);
    await read('secondary');
    expect(c.desktop.calls.last.$1, 'workspaceRead');
    expect(c.desktop.calls.last.$2, [
      {'projectId': 'p', 'sessionId': 's', 'copyId': 'c'},
      'files:read',
      'src/same.txt',
    ]);
    final calls = c.desktop.calls.length;
    c.sessions('other', []);
    await t.pump();
    expect(find.byType(ReplyMarkdown), findsOneWidget);
    c.sessions('d', []);
    await t.pumpAndSettle();
    expect(find.byType(ReplyMarkdown), findsNothing);
    expect(find.textContaining('已停止读取'), findsOneWidget);
    expect(find.byTooltip('刷新'), findsNothing);
    c.change(LinkState.offline);
    c.change(LinkState.ready);
    await t.pumpAndSettle();
    expect(c.desktop.calls.length, calls);
  });

  testWidgets('Git 的副本列表与差异都只读，主动切回项目后才能写', (t) async {
    final c = await _open(t, ToolId.git, dark: true);
    expect(find.byTooltip('暂存 same.txt'), findsOneWidget);
    expect(find.byType(TextField), findsOneWidget);
    await _tap(t, '查看会话副本');
    expect(find.byTooltip('暂存 same.txt'), findsNothing);
    expect(find.byType(TextField), findsNothing);
    expect(find.text('全部暂存'), findsNothing);
    expect(find.text('/copy'), findsOneWidget);
    await _tap(t, 'same.txt');
    expect(find.text('暂存这个文件'), findsNothing);
    expect(t.widget<DiffView>(find.byType(DiffView)).diff, '+secondary');
    expect(c.desktop.calls.last.$2.first, {
      'projectId': 'p',
      'sessionId': 's',
      'copyId': 'c',
    });
    await t.tap(find.byTooltip('返回'));
    await t.pumpAndSettle();
    await _tap(t, '切到项目目录');
    await t.tap(find.byTooltip('暂存 same.txt'));
    await t.pumpAndSettle();
    expect(c.desktop.calls.last.$1, 'projectTools:gitStage');
    expect(c.desktop.calls.last.$2, [
      {'projectId': 'p'},
      ['same.txt'],
    ]);
  });

  testWidgets('只看手机、英文窄屏与旧版电脑按项目读取', (t) async {
    final c = await _open(
      t,
      ToolId.git,
      modern: false,
      access: 'view',
      dark: true,
      english: true,
    );
    expect(find.text('电脑 · Project folder'), findsOneWidget);
    expect(find.text('/project'), findsOneWidget);
    expect(find.text('View session worktree'), findsNothing);
    expect(find.byType(TextField), findsNothing);
    expect(c.desktop.calls.single.$1, 'projectTools:gitStatus');
    expect(c.desktop.calls.single.$2, [
      {'projectId': 'p'},
    ]);
    await _tap(t, 'same.txt');
    expect(find.text('Stage this file'), findsNothing);
  });

  testWidgets('迟到的项目响应、换回旧电脑都不能让副本读到项目数据', (t) async {
    final c = await _open(t, ToolId.files);
    await _tap(t, '查看会话副本');
    final stale = c.desktop.delayed = Completer<Json>();
    await t.tap(find.byTooltip('刷新'));
    await t.pump();
    c.change(LinkState.offline);
    c.change(LinkState.ready, modern: false);
    stale.complete({
      'workspace': {'path': '/old', 'copyId': 'c'},
      'result': {'entries': []},
    });
    await t.pumpAndSettle();
    expect(find.text('/old'), findsNothing);
    expect(find.textContaining('已停止读取'), findsOneWidget);
    expect(c.desktop.calls.every((e) => e.$1 == 'workspaceRead'), isTrue);
  });

  testWidgets('差异页发现副本失效后，上层 Git 也停止读取，不再响应变更事件', (t) async {
    final c = await _open(t, ToolId.git);
    await _tap(t, '查看会话副本');
    await _tap(t, 'same.txt');
    c.desktop.gone = true;
    await t.tap(find.byTooltip('刷新'));
    await t.pumpAndSettle();
    expect(find.textContaining('已停止读取'), findsOneWidget);
    await t.tap(find.byTooltip('返回'));
    await t.pumpAndSettle();
    expect(find.textContaining('已停止读取'), findsOneWidget);
    expect(find.text('same.txt'), findsNothing);
    expect(find.text('切到项目目录'), findsNothing);
    final calls = c.desktop.calls.length;
    c.stream.add((deviceId: 'd', channel: 'projectTools:changed', data: null));
    await t.pump(const Duration(milliseconds: 500));
    expect(c.desktop.calls.length, calls);
  });
}

Future<void> _tap(WidgetTester t, String label) async {
  await t.ensureVisible(find.text(label));
  await t.tap(find.text(label));
  await t.pumpAndSettle();
}

class _Desktop extends Fake implements DesktopLink {
  @override
  LinkState state = LinkState.ready;
  @override
  Hello? hello;
  final calls = <(String, List<Object?>)>[];
  bool gone = false;
  Completer<Json>? delayed;

  @override
  Future<Object?> call(
    String method, [
    List<Object?> args = const [],
    Duration? timeout,
  ]) async {
    if (method == 'engine:projects' || method == 'engine:sessions') return [];
    calls.add((method, args));
    if (gone) throw Exception('MOBILE_WORKSPACE_GONE');
    if (delayed != null) return delayed!.future;
    final scoped = method == 'workspaceRead';
    final copy = obj(args.first)['copyId'] == 'c';
    final content = copy ? 'secondary' : 'primary';
    final branch = copy ? 'feature' : 'main';
    final result = switch (scoped ? args[1] : method) {
      'files:list' => {
        'entries': [
          if (args.last == '')
            {'name': 'src', 'kind': 'directory', 'path': 'src'}
          else
            {'name': 'same.txt', 'kind': 'file', 'path': 'src/same.txt'},
        ],
      },
      'files:read' => {'kind': 'text', 'content': content},
      'projectTools:gitStatus' => {
        'repo': true,
        'branch': branch,
        'unstaged': [
          {'path': 'same.txt', 'code': 'M'},
        ],
      },
      'projectTools:gitDiff' => {'diff': '+$content'},
      'projectTools:gitStage' => {'ok': true},
      _ => throw StateError(method),
    };
    return scoped
        ? {
            'workspace': {
              'path': copy ? '/copy' : '/project',
              'branch': branch,
              'copyId': 'c',
              'machine': 'Linux',
            },
            'result': result,
          }
        : result;
  }
}

class _Pair extends Fake implements Pairing {
  @override
  String get deviceId => 'd';
}

class _Connections extends Fake with ChangeNotifier implements Connections {
  final desktop = _Desktop();
  final stream = StreamController<DesktopEvent>.broadcast(sync: true);
  @override
  List<Pairing> get pairings => [_Pair()];
  @override
  DesktopLink link(String deviceId) => desktop;
  @override
  LinkState state(String deviceId) => desktop.state;
  @override
  Stream<DesktopEvent> get events => stream.stream;

  void change(LinkState state, {bool modern = true, String access = 'act'}) {
    desktop.state = state;
    desktop.hello = Hello.parse({
      'name': '电脑',
      'access': access,
      'workspaceRead': modern,
    });
    notifyListeners();
  }

  void sessions(String deviceId, List<Json> rows) => stream.add((
    deviceId: deviceId,
    channel: 'engine:event',
    data: {'kind': 'sessions', 'sessions': rows},
  ));
}

Future<_Connections> _open(
  WidgetTester t,
  ToolId id, {
  bool modern = true,
  String access = 'act',
  bool dark = false,
  bool english = false,
}) async {
  t.view.physicalSize = const Size(320, 880);
  t.view.devicePixelRatio = 1;
  addTearDown(t.view.reset);
  language.value = english ? AppLanguage.en : AppLanguage.zh;
  final c = _Connections()
    ..change(LinkState.ready, modern: modern, access: access);
  final lists = DesktopLists(c);
  final settings = AppSettings(persist: false);
  final notifier = NoopNotifier();
  addTearDown(() async {
    language.value = AppLanguage.zh;
    lists.dispose();
    c.dispose();
    await c.stream.close();
  });
  await t.pumpWidget(
    AppScope(
      services: AppServices(
        connections: c,
        api: IoBridgeApi(),
        lists: lists,
        settings: settings,
        notifier: notifier,
        watcher: BackgroundWatcher(notifier: notifier, settings: settings),
        demo: true,
      ),
      child: MaterialApp(
        theme: buildTheme(dark ? Brightness.dark : Brightness.light),
        builder: (context, child) => MediaQuery(
          data: MediaQuery.of(context)
              .copyWith(textScaler: const TextScaler.linear(1.3)),
          child: child!,
        ),
        home: toolPage(
          ToolContext(
            deviceId: 'd',
            project: Project({'id': 'p', 'name': '测试项目', 'path': '/project'}),
            sessionId: 's',
            openSession: (_) {},
            newSession: (_, _) {},
          ),
          id,
        ),
      ),
    ),
  );
  await t.pumpAndSettle();
  return c;
}
