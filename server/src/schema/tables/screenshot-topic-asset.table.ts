import { ForeignKeyColumn, Table } from '@immich/sql-tools';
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
}
