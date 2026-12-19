import { Column, ForeignKeyColumn, Table, type Generated } from '@immich/sql-tools';
import { ScreenshotTopicSource } from 'src/enum.js';
import { ScreenshotTopicTable } from 'src/schema/tables/screenshot-topic.table.js';
import { ScreenshotTable } from 'src/schema/tables/screenshot.table.js';

@Table('screenshot_topic_asset')
export class ScreenshotTopicAssetTable {
  @ForeignKeyColumn(() => ScreenshotTopicTable, {
    onDelete: 'CASCADE',
    onUpdate: 'CASCADE',
    primary: true,
    index: false,
  })
  topicId!: string;

  @ForeignKeyColumn(() => ScreenshotTable, { onDelete: 'CASCADE', onUpdate: 'CASCADE', primary: true, index: true })
  assetId!: string;

  @Column({ type: 'text', default: ScreenshotTopicSource.Ai })
  source!: Generated<ScreenshotTopicSource>;
}
