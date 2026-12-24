import { buildScreenshotGraph } from '#lib/utils/screenshot-graph.ts';
import { factory } from '#test/unit/factories.ts';
import { ScreenshotState } from '@immich/sdk';
import { GraphLayout } from './graph-layout.ts';

const topic = factory.screenshotTopic({ name: 'Travel' });
const { id, name, icon, parentId } = topic;
const createScreenshots = (count: number, tag: string) =>
  Array.from({ length: count }, () => factory.screenshot({ tags: [tag], topics: [{ id, name, icon, parentId }] }));

describe('GraphLayout', () => {
  it('keeps screenshots inside their cluster and clusters apart', () => {
    const screenshots = ['vienna', 'prague', 'berlin'].flatMap((tag) => createScreenshots(10, tag));
    const layout = new GraphLayout();
    layout.update(
      buildScreenshotGraph([topic], screenshots, { states: new Set([ScreenshotState.Inbox]), noTopicLabel: '' }),
    );
    layout.settle(5000);

    const clusters = layout.nodes.filter(({ type }) => type === 'cluster');
    expect(clusters).toHaveLength(3);
    for (const cluster of clusters) {
      const members = layout.nodes.filter(
        (node) => node.type === 'screenshot' && layout.getParent(node)?.id === cluster.id,
      );
      expect(members).toHaveLength(10);
      for (const { x, y } of members) {
        expect(Math.hypot(x - cluster.x, y - cluster.y)).toBeLessThan(cluster.radius);
      }
      const others = clusters.filter((other) => other !== cluster);
      for (const other of others) {
        expect(Math.hypot(other.x - cluster.x, other.y - cluster.y)).toBeGreaterThan(cluster.radius + other.radius);
      }
    }
  });
});
