import 'dart:async';

import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_image_compress/flutter_image_compress.dart' show XFile;
import 'package:pixelsky_app/data/images.dart';
import 'package:pixelsky_app/data/session_drafts.dart';

void main() {
  late SessionDrafts drafts;
  setUp(() => drafts = SessionDrafts());
  tearDown(() => drafts.dispose());

  test('分享追加等待上一张压缩完成，清除后迟到的图片不能重新进入草稿', () async {
    for (final clear in [false, true]) {
      final release = Completer<void>();
      final started = <String>[];
      final images = PendingImages(
        compress: (file, budget) async {
          started.add(file.name);
          await release.future;
          return {'id': file.name, 'bytes': 12};
        },
      );
      final picked = images.add([XFile('one.jpg')]);
      final shared = images.addPaths(['two.jpg']);
      expect(started, ['one.jpg']);
      if (clear) images.discardAll();
      release.complete();
      await Future.wait([picked, shared]);
      expect(
        images.images.map((i) => i['id']),
        clear ? isEmpty : ['one.jpg', 'two.jpg'],
      );
      if (clear) expect(started, ['one.jpg']);
      expect(images.busy, isFalse);
      images.dispose();
    }
  });

  test('相同会话 ID 按电脑隔离，路由重叠不会用旧页覆盖新内容', () {
    final old = drafts.open('a', 's')..text = '原话';
    final other = drafts.open('b', 's');
    expect(other.text, isEmpty);
    other.text = '另一台电脑';
    final next = drafts.open('a', 's')..text = '改过了';
    drafts.close(old);
    expect(next.text, '改过了');
    drafts.forget('a');
    expect(next.removed, isTrue);
    expect(next.text, isEmpty);
    final fresh = drafts.open('a', 's');
    expect(fresh.text, isEmpty);
    drafts.close(next);
    expect(fresh.removed, isFalse);
    expect(other.text, '另一台电脑');
    drafts.close(fresh);
    drafts.close(other);
  });

  test('发送中切页和改回相同文字也保留新版本，成功只移除随消息发出的图', () async {
    final draft = drafts.open('a', 's')..text = '先发';
    draft.images.restore([
      {'id': 'one', 'dataBase64': 'YQ=='},
    ]);
    final sent = Completer<void>();
    final sending = draft.send((text, files) {
      expect(text, '先发');
      expect(files.single['id'], 'one');
      return sent.future;
    });
    drafts.close(draft);
    final returned = drafts.open('a', 's');
    expect(returned.sending, isTrue);
    await returned.send((_, _) async => fail('不能重复提交'));
    returned.text = '继续写';
    returned.text = '先发';
    returned.images.restore([
      {'id': 'two', 'dataBase64': 'Yg=='},
    ]);
    sent.complete();
    await sending;
    expect(returned.text, '先发');
    expect(returned.images.images.single['id'], 'two');
    expect(returned.sending, isFalse);
    await expectLater(
      returned.send((_, _) async => throw TimeoutException('offline')),
      throwsA(isA<TimeoutException>()),
    );
    expect(returned.text, '先发');
    expect(returned.images.images, hasLength(1));
    await returned.send((_, _) async {});
    expect(returned.hasContent, isFalse);
    drafts.close(returned);
  });

  test('切页后的成功回执清理原稿，不污染已删除后重新打开的同名会话', () async {
    for (final removed in [false, true]) {
      final draft = drafts.open('a', 's')..text = '待发';
      final sent = Completer<void>();
      final sending = draft.send((_, _) => sent.future);
      drafts.close(draft);
      if (removed) drafts.forget('a', 's');
      final next = drafts.open('a', 's');
      if (removed) next.text = '新会话';
      sent.complete();
      await sending;
      expect(next.text, removed ? '新会话' : '');
      drafts.close(next);
    }
  });

  test('图片超过保留上限只释放较早的图片，保留文字、选区和重选提示', () {
    for (var i = 0; i <= SessionDrafts.imageLimit; i++) {
      final d = drafts.open('a', '$i')..text = '草稿$i';
      d.selection = const TextSelection.collapsed(offset: 1);
      d.images.restore([
        {'id': 'a', 'dataBase64': 'YQ=='},
      ]);
      drafts.close(d);
    }
    final oldest = drafts.open('a', '0');
    expect(oldest.images.images, isEmpty);
    expect(oldest.images.error, isNotNull);
    expect(oldest.text, '草稿0');
    expect(oldest.selection.baseOffset, 1);
    final other = drafts.open('a', '1');
    expect(other.images.images, hasLength(1));
    drafts.close(oldest);
    drafts.close(other);
  });
}
