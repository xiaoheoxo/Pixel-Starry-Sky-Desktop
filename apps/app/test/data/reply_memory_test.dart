import 'package:flutter_test/flutter_test.dart';
import 'package:pixelsky_app/data/questions.dart';
import 'package:pixelsky_app/data/reply_prompt.dart';
import 'package:pixelsky_app/data/session_drafts.dart';

AsyncQuestions _question(String id, String title) => AsyncQuestions(id, [
  Question({'question': title}),
]);

void main() {
  test('两题选择同样的内容，只有同一题丢回执后重试才沿用发送编号', () {
    final memory = ReplyMemory();
    addTearDown(memory.dispose);
    final first = _question('a', '先测哪个？');
    final second = _question('a', '还测哪个？');
    String submit(ReplyPrompt prompt) {
      memory.begin(prompt);
      final attempt = memory.attempts.begin('首页');
      memory.attempts.unconfirmed(attempt);
      memory.finish(received: false);
      return attempt.id;
    }

    final id = submit(first);
    expect(submit(first), id);
    expect(submit(second), isNot(id));
  });

  test('退出后恢复同一台电脑同一会话的回答和跳过状态，移除配对后清空', () {
    final drafts = SessionDrafts();
    addTearDown(drafts.dispose);
    final question = _question('a', '补充');
    const step = NextStep('b', '已完成', '要继续吗？', ['继续']);
    final first = drafts.open('pc', 's');
    first.replies.choicesFor(question)['补充'] = const QuestionDraft(
      text: '保留原色',
    );
    first.replies.dismiss(step);
    drafts.close(first);

    for (final (device, session) in [('pc', 'other'), ('other', 's')]) {
      final other = drafts.open(device, session);
      expect(other.replies.choicesFor(question), isEmpty);
      expect(other.replies.dismissed, isEmpty);
      drafts.close(other);
    }

    final returned = drafts.open('pc', 's');
    final same = _question('a', '补充');
    expect(returned.replies.choicesFor(same)['补充']?.text, '保留原色');
    expect(returned.replies.dismissed, contains(step.identity));
    drafts.forget('pc');
    expect(returned.replies.isEmpty, isTrue);
    drafts.close(returned);
    final fresh = drafts.open('pc', 's');
    expect(fresh.replies.isEmpty, isTrue);
    drafts.close(fresh);
  });

  test('题干相同但条目不同，旧题发送成功时仍保留新题的手填内容', () {
    final memory = ReplyMemory();
    addTearDown(memory.dispose);
    final first = _question('a', '补充');
    final next = _question('b', '补充');
    memory.choicesFor(first)['补充'] = const QuestionDraft(text: '第一题');
    memory.begin(first);
    expect(memory.choicesFor(next), isEmpty);
    memory.choicesFor(next)['补充'] = const QuestionDraft(text: '第二题');
    memory.finish(received: true);
    expect(memory.dismissed, {first.identity});
    expect(memory.choicesFor(next)['补充']?.text, '第二题');
  });
}
