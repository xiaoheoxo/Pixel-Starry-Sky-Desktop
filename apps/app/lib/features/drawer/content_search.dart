import 'package:material_ui/material_ui.dart';

import '../../app/scope.dart';
import '../../data/content_search.dart';
import '../../i18n/i18n.dart';
import '../../ui/theme/tokens.dart';
import '../../ui/theme/theme.dart';
import '../../ui/theme/type.dart';
import '../../ui/widgets.dart';
import '../session/session_screen.dart';

void openContentSearch(BuildContext context, String deviceId, String initial) {
  Navigator.push(
    context,
    MaterialPageRoute<void>(
      builder: (_) => _Search(deviceId: deviceId, initial: initial),
    ),
  );
}

class _Search extends StatefulWidget {
  const _Search({required this.deviceId, required this.initial});
  final String deviceId;
  final String initial;

  @override
  State<_Search> createState() => _SearchState();
}

class _SearchState extends State<_Search> {
  late final _input = TextEditingController(text: widget.initial);
  late final ContentSearch _search;

  @override
  void initState() {
    super.initState();
    _search = ContentSearch(
      AppScope.read(context).connections,
      widget.deviceId,
      initial: widget.initial,
    );
  }

  @override
  void dispose() {
    _input.dispose();
    _search.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final c = context.colors;
    final paired = AppScope.of(context).connections.pairings
        .where((p) => p.deviceId == widget.deviceId)
        .firstOrNull;
    return AppScreen(
      title: L('搜内容', 'Search content'),
      subtitle: paired?.desktopName,
      leading: RoundIconButton(
        icon: Icons.arrow_back,
        tooltip: L('返回', 'Back'),
        onPressed: () => Navigator.pop(context),
      ),
      body: ListenableBuilder(
        listenable: _search,
        builder: (context, _) {
          final page = _search.page;
          final status = _search.status;
          final message = switch (status) {
            SearchStatus.loading => L('正在搜索…', 'Searching…'),
            SearchStatus.empty => L(
              '输入原文或报错关键词',
              'Enter words from a message or error',
            ),
            SearchStatus.offline => L(
              '电脑未连接，可返回列表按标题筛选',
              'Offline. Go back to filter titles.',
            ),
            SearchStatus.unsupported => L(
              '电脑版暂不支持内容搜索，可返回按标题筛选',
              'Content search is unavailable. Go back to filter titles.',
            ),
            SearchStatus.changed => L(
              '已切换电脑，请返回列表重新搜索',
              'Computer changed. Go back to start another search.',
            ),
            SearchStatus.failed => L('搜索失败，请重试', 'Search failed. Try again.'),
            SearchStatus.ready when page!.partial && page.truncated => L(
              '部分记录未能读取，仅显示前 ${SearchPage.limit} 条结果',
              'Some records could not be read. Showing the first ${SearchPage.limit} results.',
            ),
            SearchStatus.ready when page!.partial => L(
              '部分记录未能读取，以下仅显示可用结果',
              'Some records could not be read.',
            ),
            SearchStatus.ready when page!.truncated => L(
              '仅显示前 ${SearchPage.limit} 条，请缩小搜索范围',
              'Showing the first ${SearchPage.limit} results. Refine your search.',
            ),
            SearchStatus.ready when page!.hits.isEmpty => L(
              '没有匹配的内容',
              'No matches',
            ),
            SearchStatus.ready => L(
              '找到 ${page!.hits.length} 条结果',
              'Results · ${page.hits.length}',
            ),
          };
          return Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 8, 16, 6),
                child: TextField(
                  controller: _input,
                  autofocus: widget.initial.isEmpty,
                  maxLength: 200,
                  textInputAction: TextInputAction.search,
                  onSubmitted: (v) => _search.edit(v, immediately: true),
                  onChanged: _search.edit,
                  decoration: InputDecoration(
                    counterText: '',
                    hintText: L('搜索消息与工具输出', 'Search messages and tool output'),
                    prefixIcon: const Icon(Icons.search),
                    suffixIcon: _input.text.isEmpty
                        ? null
                        : IconButton(
                            tooltip: L('清空', 'Clear'),
                            icon: const Icon(Icons.close),
                            onPressed: () {
                              _input.clear();
                              _search.edit('');
                            },
                          ),
                    filled: true,
                    fillColor: c.bgSubtle,
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(Radii.card),
                      borderSide: BorderSide.none,
                    ),
                  ),
                ),
              ),
              if (status == SearchStatus.loading)
                const LinearProgressIndicator(),
              Expanded(
                child: ListView.builder(
                  key: ValueKey(_input.text),
                  padding: const EdgeInsets.only(bottom: 32),
                  keyboardDismissBehavior:
                      ScrollViewKeyboardDismissBehavior.onDrag,
                  itemCount: 1 + (page?.hits.length ?? 0),
                  itemBuilder: (context, index) {
                    if (index == 0) {
                      return Padding(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 20,
                          vertical: 8,
                        ),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              L(
                                '仅搜索这台电脑的本机会话，不含 SSH',
                                'Local conversations on this computer only. SSH is excluded.',
                              ),
                              style: TextStyle(
                                fontSize: Fs.meta,
                                color: c.textMuted,
                              ),
                            ),
                            const SizedBox(height: 6),
                            Text(
                              message,
                              style: TextStyle(
                                fontSize: Fs.ui,
                                color: c.textSecondary,
                              ),
                            ),
                            if (status == SearchStatus.failed)
                              TextButton(
                                onPressed: () => _search.edit(
                                  _input.text,
                                  immediately: true,
                                ),
                                child: Text(L('重试', 'Retry')),
                              ),
                          ],
                        ),
                      );
                    }
                    final hit = page!.hits[index - 1];
                    return InkWell(
                      onTap: () {
                        if (!identical(page, _search.page)) return;
                        FocusScope.of(context).unfocus();
                        openSession(
                          context,
                          widget.deviceId,
                          hit.sessionId,
                          focusItem: hit.itemId?.isNotEmpty == true
                              ? hit.itemId
                              : null,
                        );
                      },
                      child: Padding(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 20,
                          vertical: 12,
                        ),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              hit.project.isEmpty
                                  ? L('本机会话', 'Local conversation')
                                  : hit.project,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(
                                fontSize: Fs.meta,
                                color: c.textMuted,
                              ),
                            ),
                            const SizedBox(height: 4),
                            Text(
                              hit.title.isEmpty
                                  ? L('未命名会话', 'Untitled conversation')
                                  : hit.title,
                              maxLines: 2,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(
                                fontSize: Fs.ui,
                                fontWeight: FontWeight.w600,
                                color: c.text,
                              ),
                            ),
                            if (hit.parts.isNotEmpty) ...[
                              const SizedBox(height: 6),
                              Text.rich(
                                TextSpan(
                                  children: [
                                    for (final part in hit.parts)
                                      TextSpan(
                                        text: part.text,
                                        style: part.match
                                            ? TextStyle(
                                                backgroundColor: c.accentSoft,
                                                color: c.accentText,
                                                fontWeight: FontWeight.w600,
                                              )
                                            : null,
                                      ),
                                  ],
                                ),
                                maxLines: 4,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(
                                  fontSize: Fs.list,
                                  height: Lh.ui,
                                  color: c.textSecondary,
                                ),
                              ),
                            ],
                          ],
                        ),
                      ),
                    );
                  },
                ),
              ),
            ],
          );
        },
      ),
    );
  }
}
