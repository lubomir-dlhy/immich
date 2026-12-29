import 'dart:math' as math;

import 'package:immich_mobile/data/db/main/query/merged_asset.drift.dart';

typedef BucketRange = ({String? fromDate, String? beforeDate, int offset, int expected});

BucketRange? findBucketRange(List<MergedBucketResult> buckets, int offset, int count) {
  final total = buckets.fold(0, (sum, bucket) => sum + bucket.assetCount);
  if (offset < 0 || count <= 0 || offset >= total) {
    return null;
  }

  var first = 0;
  var skipped = 0;
  while (skipped + buckets[first].assetCount <= offset) {
    skipped += buckets[first++].assetCount;
  }

  var last = first;
  var covered = skipped + buckets[first].assetCount;
  while (covered < offset + count && last < buckets.length - 1) {
    covered += buckets[++last].assetCount;
  }

  // The outer ends stay open so assets newer or older than the known buckets are not cut off.
  final isNewest = first == 0;
  final isOldest = last == buckets.length - 1;
  if (isNewest && isOldest) {
    return null;
  }

  return (
    fromDate: isOldest ? null : buckets[last].bucketDate,
    beforeDate: isNewest ? null : buckets[first - 1].bucketDate,
    offset: offset - skipped,
    expected: math.min(count, total - offset),
  );
}
