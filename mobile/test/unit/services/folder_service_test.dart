import 'package:flutter_test/flutter_test.dart';
import 'package:immich_mobile/constants/enums.dart';
import 'package:immich_mobile/models/folder/root_folder.model.dart';
import 'package:immich_mobile/repositories/folder_api.repository.dart';
import 'package:immich_mobile/services/folder.service.dart';
import 'package:mocktail/mocktail.dart';

class _MockFolderApiRepository extends Mock implements FolderApiRepository {}

List<String> _flatten(RootFolder folder) => [
  for (final sub in folder.subfolders) ...['${sub.path} > ${sub.name}', ..._flatten(sub)],
];

void main() {
  late _MockFolderApiRepository repository;
  late FolderService sut;

  setUp(() {
    repository = _MockFolderApiRepository();
    sut = FolderService(repository);
  });

  Future<List<String>> build(List<String> paths, [SortOrder order = SortOrder.asc]) async {
    when(() => repository.getAllUniquePaths()).thenAnswer((_) async => paths);
    final root = await sut.getFolderStructure(order);
    expect(root.path, '/');
    return _flatten(root);
  }

  group('getFolderStructure', () {
    test('sorts every level in the requested order', () async {
      const paths = ['/b/y', '/a/x', '/c', '/b/z', '/a/w', '/b/x'];

      expect(await build(paths), [
        ' > a', '/a > w', '/a > x', //
        ' > b', '/b > x', '/b > y', '/b > z',
        ' > c',
      ]);
      expect(await build(paths, SortOrder.desc), [
        ' > c',
        ' > b', '/b > z', '/b > y', '/b > x', //
        ' > a', '/a > x', '/a > w',
      ]);
    });

    test('keeps folders with the same name under different parents apart', () async {
      expect(await build(['/a/2024', '/b/2024/a', '/2024']), [
        ' > 2024',
        ' > a',
        '/a > 2024',
        ' > b',
        '/b > 2024',
        '/b/2024 > a',
      ]);
    });

    test('adds each folder once, whatever order its paths arrive in', () async {
      const expected = [' > a', '/a > b', '/a/b > c'];

      expect(await build(['/a', '/a/b', '/a/b/c', '/a/b']), expected);
      expect(await build(['/a/b/c', '/a/b', '/a']), expected);
    });

    test('ignores empty segments and a missing leading slash', () async {
      expect(await build(['a//b/', '/a/b', '//a/c']), [' > a', '/a > b', '/a > c']);
      expect(await build(['/', '', '//']), isEmpty);
      expect(await build([]), isEmpty);
    });

    test('treats names literally', () async {
      expect(await build(['/_root_/a', '/a', '/A', '/é', '/b c']), [
        ' > A',
        ' > _root_',
        '/_root_ > a',
        ' > a',
        ' > b c',
        ' > é',
      ]);
    });
  });
}
