import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:pixelsky_app/data/background_agents.dart';
import 'package:pixelsky_app/data/session_controller.dart';
import 'package:pixelsky_app/data/session_view.dart';
import 'package:pixelsky_app/features/session/background_strip.dart';
import 'package:pixelsky_app/i18n/i18n.dart';
import 'package:pixelsky_app/protocol/json.dart';
import 'package:pixelsky_app/ui/theme/theme.dart';

class _Session extends Fake with ChangeNotifier implements SessionController {
  @override
  int generation = 0;
  @override
  int historyRevision = 0;
  @override
  bool synchronized = true;
  @override
  SessionView view = const SessionView();
  @override
  List<Item> get visibleItems => view.items;

  void update(List<Json> agents, {int count = 0}) {
    view = SessionView(
      snapshot: {
        'subagents': agents,
        'background': count,
        'items': [
          {'kind': 'tool', 'id': 'dispatch', 'tool': 'task'},
        ],
      },
    );
    notifyListeners();
  }
}

void main() {
  late _Session session;
  late ScrollController scroll;
  late List<String> located;
  setUp(() {
    session = _Session();
    scroll = ScrollController(initialScrollOffset: 200);
    located = [];
    language.value = AppLanguage.zh;
  });
  tearDown(() {
    session.dispose();
    scroll.dispose();
    language.value = AppLanguage.zh;
  });

  Future<void> show(
    WidgetTester t, {
    bool compact = true,
    bool dark = false,
  }) async {
    t.view.physicalSize = const Size(320, 600);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.resetPhysicalSize);
    addTearDown(t.view.resetDevicePixelRatio);
    await t.pumpWidget(
      MaterialApp(
        theme: buildTheme(dark ? Brightness.dark : Brightness.light),
        home: Scaffold(
          body: Column(
            children: [
              Expanded(
                child: ListView(
                  controller: scroll,
                  children: const [SizedBox(height: 1500)],
                ),
              ),
              ListenableBuilder(
                listenable: session,
                builder: (context, _) => BackgroundStrip(
                  session: session,
                  agents: agentTasks(
                    session.view.snapshot,
                    session.visibleItems,
                  ),
                  count: session.view.snapshot!['background'] as int,
                  compact: compact,
                  onLocate: located.add,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Future<void> open(WidgetTester t) async {
    await t.tap(find.byType(BackgroundStrip));
    await t.pumpAndSettle();
  }

  const failed = {
    'id': 'f',
    'label': '检查构建',
    'status': 'failed',
    'result': '缺少依赖',
    'toolUseId': 'dispatch',
  };
  const running = {
    'id': 'r',
    'label': '检查语法',
    'status': 'running',
    'summary': '已读 2 个文件',
  };
  const done = {
    'id': 'd',
    'label': '检查格式',
    'status': 'completed',
    'result': '格式正确',
  };

  testWidgets('窄屏运行入口，失败原因优先，关闭保留阅读位置，显式定位仅跳对应步骤', (t) async {
    session.update([done, running, failed]);
    await show(t);
    expect(find.text('3'), findsOneWidget);
    await open(t);
    expect(find.text('并行任务 · 3'), findsOneWidget);
    expect(
      t.getTopLeft(find.text('缺少依赖')).dy,
      lessThan(t.getTopLeft(find.text('运行中')).dy),
    );
    expect(find.text('已读 2 个文件'), findsOneWidget);
    expect(find.text('格式正确'), findsOneWidget);
    expect(find.byTooltip('定位到会话步骤'), findsOneWidget);
    await t.tapAt(const Offset(16, 12));
    await t.pumpAndSettle();
    expect(located, isEmpty);
    expect(scroll.offset, 200);
    await open(t);
    await t.tap(find.byTooltip('定位到会话步骤'));
    await t.pumpAndSettle();
    expect(located, ['dispatch']);
    expect(find.text('缺少依赖'), findsNothing);
  });

  testWidgets('面板实时更新，连接更新后旧任务和定位立即失效', (t) async {
    session.update([running, done]);
    await show(t, compact: false);
    await open(t);
    session.update([failed, done]);
    await t.pump();
    expect(find.text('缺少依赖'), findsOneWidget);
    expect(find.text('已读 2 个文件'), findsNothing);
    session.generation++;
    session.update([failed]);
    await t.pump();
    expect(find.text('缺少依赖'), findsNothing);
    expect(find.byTooltip('定位到会话步骤'), findsNothing);
    expect(located, isEmpty);
  });

  testWidgets('只有后台数量或只到了一条详情时，摘要仍显示电脑给出的数量', (t) async {
    session.update([], count: 3);
    await show(t, compact: false);
    expect(find.text('后台 3 个子智能体在跑'), findsOneWidget);
    expect(find.byIcon(Icons.chevron_right), findsNothing);
    session.update([
      {...running, 'background': true},
    ], count: 3);
    await t.pump();
    expect(find.text('后台 3 个子智能体在跑'), findsOneWidget);
    expect(find.byIcon(Icons.chevron_right), findsOneWidget);
  });

  testWidgets('深色英文窄屏，长任务列表可滚动到底，回退后不可再定位', (t) async {
    language.value = AppLanguage.en;
    session.update([
      failed,
      for (var i = 0; i < 25; i++)
        {
          'id': 'id-$i',
          'label': 'long task ' * 25,
          'status': 'completed',
          'result': 'result-$i',
        },
    ]);
    await show(t, dark: true);
    await open(t);
    expect(find.text('Failed'), findsOneWidget);
    expect(find.byTooltip('Show step in conversation'), findsOneWidget);
    await t.scrollUntilVisible(
      find.text('result-24'),
      300,
      scrollable: find.descendant(
        of: find.byType(BottomSheet),
        matching: find.byType(Scrollable),
      ),
    );
    await t.pumpAndSettle();
    expect(find.text('result-24'), findsOneWidget);
    session.historyRevision++;
    session.update([failed]);
    await t.pumpAndSettle();
    expect(find.byTooltip('Show step in conversation'), findsNothing);
    expect(t.takeException(), isNull);
  });
}
