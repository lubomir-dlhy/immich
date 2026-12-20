import {
  Column,
  CreateDateColumn,
  ForeignKeyColumn,
  Index,
  Table,
  UpdateDateColumn,
  type Generated,
  type Timestamp,
} from '@immich/sql-tools';
import { UpdateIdColumn, UpdatedAtTrigger } from 'src/decorators.js';
import { ScreenshotState } from 'src/enum.js';
import { AssetTable } from 'src/schema/tables/asset.table.js';
import { UserTable } from 'src/schema/tables/user.table.js';

@Table('screenshot')
@UpdatedAtTrigger('screenshot_updatedAt')
@Index({ columns: ['ownerId', 'state'] })
export class ScreenshotTable {
  @ForeignKeyColumn(() => AssetTable, { onDelete: 'CASCADE', onUpdate: 'CASCADE', primary: true })
  assetId!: string;

  @ForeignKeyColumn(() => UserTable, { onDelete: 'CASCADE', onUpdate: 'CASCADE', nullable: false, index: false })
  ownerId!: string;

  @Column({ type: 'boolean' })
  isScreenshot!: boolean;

  @Column({ type: 'real' })
  confidence!: number;

  @Column({ type: 'text' })
  kind!: string;

  @Column({ type: 'text' })
  title!: string;

  @Column({ type: 'text' })
  summary!: string;

  @Column({ type: 'text', array: true })
  keyPoints!: string[];

  @Column({ type: 'text', array: true })
  tags!: string[];

  @Column({ type: 'text', array: true })
  links!: string[];

  @Column({ type: 'text', nullable: true })
  language!: string | null;

  @Column({ type: 'text', nullable: true })
  model!: string | null;

  @Column({ type: 'text', default: ScreenshotState.Inbox })
  state!: Generated<ScreenshotState>;

  @Column({ type: 'text' })
  searchText!: string;

  @Column({ type: 'timestamp with time zone' })
  analyzedAt!: Timestamp;

  @Column({ type: 'timestamp with time zone', nullable: true })
  reviewedAt!: Timestamp | null;

  @Column({ type: 'timestamp with time zone', nullable: true })
  topicsEditedAt!: Timestamp | null;

  @Column({ type: 'timestamp with time zone', nullable: true })
  removedAt!: Timestamp | null;

  @CreateDateColumn()
  createdAt!: Generated<Timestamp>;

  @UpdateDateColumn()
  updatedAt!: Generated<Timestamp>;

  @UpdateIdColumn({ index: true })
  updateId!: Generated<string>;
}
