// 会话里的只读并行任务入口。运行时可收成数量按钮，单独使用时保留原来的后台提示。
import 'package:material_ui/material_ui.dart';

import '../../data/background_agents.dart';
import '../../data/session_controller.dart';
import '../../i18n/i18n.dart';
import '../../ui/theme/tokens.dart';
import '../../ui/theme/type.dart';
import '../../ui/widgets.dart';

String backgroundText(int n) =>
    L('后台 $n 个子智能体在跑', '$n subagent${n == 1 ? '' : 's'} running in background');

String _title(int n) => L('并行任务 · $n', 'Parallel tasks · $n');

String _label(AgentState state) => switch (state) {
  AgentState.failed => L('失败', 'Failed'),
  AgentState.waiting => L('待处理', 'Needs input'),
  AgentState.running => L('运行中', 'Running'),
  AgentState.queued => L('排队中', 'Queued'),
  AgentState.stopped => L('已停止', 'Stopped'),
  AgentState.completed => L('已完成', 'Completed'),
  AgentState.unknown => L('状态未知', 'Unknown'),
};

Color _color(AppColors c, AgentState? state) => switch (state) {
  AgentState.failed => c.danger,
  AgentState.waiting => c.warn,
  AgentState.running => c.accent,
  AgentState.completed => c.success,
  _ => c.textMuted,
};

class BackgroundStrip extends StatelessWidget {
  const BackgroundStrip({
    super.key,
    required this.session,
    required this.agents,
    required this.count,
    required this.onLocate,
    this.compact = false,
  });

  final SessionController session;
  final List<BackgroundAgent> agents;

  /// 电脑报的后台数量，详情可能还没到。
  final int count;
  final ValueChanged<String> onLocate;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    final c = context.colors;
    final n = count > agents.length ? count : agents.length;
    final state = agents.firstOrNull?.state;
    final color = _color(c, state);
    final backgroundOnly = agents.every(
      (a) => a.background && a.state == AgentState.running,
    );
    final String summary;
    if (backgroundOnly) {
      summary = n == 1 && agents.isNotEmpty
          ? '${backgroundText(1)} · ${agents.first.label}'
          : backgroundText(n);
    } else {
      final counts = <AgentState, int>{};
      for (final agent in agents) {
        counts[agent.state] = (counts[agent.state] ?? 0) + 1;
      }
      summary = [
        _title(n),
        for (final e in counts.entries) '${_label(e.key)} ${e.value}',
      ].join(' · ');
    }
    final open = agents.isEmpty ? null : () => _show(context);
    if (compact) {
      return Tooltip(
        message: summary,
        child: InkWell(
          onTap: open,
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 5),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(Icons.call_split, size: 16, color: color),
                const SizedBox(width: 4),
                Text(
                  '$n',
                  style: TextStyle(
                    fontSize: Fs.meta,
                    color: color,
                    fontWeight: FontWeight.w600,
                  ),
                ),
              ],
            ),
          ),
        ),
      );
    }
    return InkWell(
      onTap: open,
      child: Container(
        padding: const EdgeInsets.fromLTRB(10, 4, 10, 8),
        margin: const EdgeInsets.only(bottom: 2),
        decoration: BoxDecoration(
          border: Border(bottom: BorderSide(color: c.borderSubtle)),
        ),
        child: Row(
          children: [
            if (backgroundOnly) ...[
              SizedBox.square(
                dimension: 12,
                child: CircularProgressIndicator(
                  strokeWidth: 1.5,
                  color: c.accent,
                ),
              ),
              const SizedBox(width: 8),
            ],
            Icon(Icons.call_split, size: 15, color: color),
            const SizedBox(width: 6),
            Expanded(
              child: Text(
                summary,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(fontSize: Fs.meta, color: c.textSecondary),
              ),
            ),
            if (open != null)
              Icon(Icons.chevron_right, size: 16, color: c.textMuted),
          ],
        ),
      ),
    );
  }

  Future<void> _show(BuildContext context) async {
    final generation = session.generation;
    final revision = session.historyRevision;
    bool valid() =>
        session.synchronized &&
        session.generation == generation &&
        session.historyRevision == revision;
    final target = await showPanel<BackgroundAgent>(
      context,
      (context) => ListenableBuilder(
        listenable: session,
        builder: (context, _) {
          final snapshot = valid() ? session.view.snapshot : null;
          return _AgentPanel(
            agents: snapshot == null
                ? const []
                : agentTasks(snapshot, session.visibleItems),
            count: (snapshot?['background'] as num?)?.toInt() ?? 0,
          );
        },
      ),
    );
    // 打开期间主会话可能结束、重新连接或回退。只在同一份记录中定位仍然对应的步骤。
    if (target == null || target.itemId == null || !valid()) return;
    final latest = agentTasks(session.view.snapshot, session.visibleItems);
    if (latest.any((a) => a.id == target.id && a.itemId == target.itemId)) {
      onLocate(target.itemId!);
    }
  }
}

class _AgentPanel extends StatelessWidget {
  const _AgentPanel({required this.agents, required this.count});
  final List<BackgroundAgent> agents;
  final int count;

  @override
  Widget build(BuildContext context) {
    final c = context.colors;
    final active = agents.where(
      (a) => a.state == AgentState.running || a.state == AgentState.waiting,
    );
    return SafeArea(
      child: ConstrainedBox(
        constraints: BoxConstraints(
          maxHeight: MediaQuery.sizeOf(context).height * .85,
        ),
        child: ListView.builder(
          shrinkWrap: true,
          padding: const EdgeInsets.fromLTRB(20, 0, 20, 16),
          itemCount: agents.length + 1,
          itemBuilder: (context, i) {
            if (i > 0) return _AgentRow(agents[i - 1]);
            return Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  agents.isEmpty
                      ? L('并行任务', 'Parallel tasks')
                      : _title(agents.length),
                  style: TextStyle(
                    fontSize: Fs.section,
                    fontWeight: FontWeight.w600,
                    color: c.text,
                  ),
                ),
                const SizedBox(height: 4),
                Text(
                  agents.isEmpty
                      ? L(
                          '任务列表已更新，请返回会话重新查看。',
                          'Tasks changed. Reopen the list from the conversation.',
                        )
                      : count > active.where((a) => a.background).length
                      ? backgroundText(count)
                      : active.isNotEmpty
                      ? L(
                          '仅供查看。如需停止任务，请在电脑上操作。',
                          'View only. Stop tasks on the computer.',
                        )
                      : L('仅供查看', 'View only'),
                  style: TextStyle(fontSize: Fs.meta, color: c.textMuted),
                ),
                const SizedBox(height: 12),
              ],
            );
          },
        ),
      ),
    );
  }
}

class _AgentRow extends StatelessWidget {
  const _AgentRow(this.agent);
  final BackgroundAgent agent;

  @override
  Widget build(BuildContext context) {
    final c = context.colors;
    final color = _color(c, agent.state);
    Widget detail(String label, String text, Color foreground) => Padding(
      padding: const EdgeInsets.only(top: 4),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            label,
            style: TextStyle(fontSize: Fs.meta, color: c.textMuted),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              text,
              style: TextStyle(fontSize: Fs.list, color: foreground),
            ),
          ),
        ],
      ),
    );
    final failed = agent.state == AgentState.failed;
    return Container(
      padding: const EdgeInsets.symmetric(vertical: 12),
      decoration: BoxDecoration(
        border: Border(top: BorderSide(color: c.borderSubtle)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(
                agent.workflow ? Icons.account_tree_outlined : Icons.call_split,
                size: 16,
                color: color,
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  agent.label,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontSize: Fs.ui,
                    fontWeight: FontWeight.w600,
                    color: c.text,
                  ),
                ),
              ),
              const SizedBox(width: 8),
              Text(
                _label(agent.state),
                style: TextStyle(
                  fontSize: Fs.meta,
                  fontWeight: FontWeight.w600,
                  color: color,
                ),
              ),
              if (agent.itemId != null)
                IconButton(
                  tooltip: L('定位到会话步骤', 'Show step in conversation'),
                  icon: Icon(
                    Icons.my_location_outlined,
                    size: 18,
                    color: c.accent,
                  ),
                  onPressed: () => Navigator.pop(context, agent),
                ),
            ],
          ),
          if (agent.result case final result?)
            detail(L('结果', 'Result'), result, failed ? c.danger : c.textBody),
          if (agent.message case final message?)
            detail(
              agent.state.ended ? L('摘要', 'Summary') : L('进度', 'Progress'),
              message,
              failed && agent.result == null ? c.danger : c.textSecondary,
            ),
          if (agent.task case final task?)
            detail(L('任务', 'Task'), task, c.textSecondary),
        ],
      ),
    );
  }
}
