import {
  Column,
  CreateDateColumn,
  ForeignKeyColumn,
  Index,
  PrimaryGeneratedColumn,
  Table,
  UpdateDateColumn,
  type Generated,
  type Timestamp,
} from '@immich/sql-tools';
import { UpdateIdColumn, UpdatedAtTrigger } from 'src/decorators.js';
import { ScreenshotTopicSource } from 'src/enum.js';
import { UserTable } from 'src/schema/tables/user.table.js';
import { SCREENSHOT_TOPIC_NAME_CONSTRAINT } from 'src/utils/database.js';

@Table('screenshot_topic')
@UpdatedAtTrigger('screenshot_topic_updatedAt')
@Index({ name: SCREENSHOT_TOPIC_NAME_CONSTRAINT, expression: '"ownerId", lower("name")', unique: true })
export class ScreenshotTopicTable {
  @PrimaryGeneratedColumn()
  id!: Generated<string>;

  @ForeignKeyColumn(() => UserTable, { onDelete: 'CASCADE', onUpdate: 'CASCADE', nullable: false, index: false })
  ownerId!: string;

  @ForeignKeyColumn(() => ScreenshotTopicTable, {
    onDelete: 'SET NULL',
    onUpdate: 'CASCADE',
    nullable: true,
    index: true,
  })
  parentId!: string | null;

  @Column({ type: 'text' })
  name!: string;

  @Column({ type: 'text', nullable: true })
  icon!: string | null;

  @Column({ type: 'text' })
  source!: ScreenshotTopicSource;

  @CreateDateColumn()
  createdAt!: Generated<Timestamp>;

  @UpdateDateColumn()
  updatedAt!: Generated<Timestamp>;

  @UpdateIdColumn({ index: true })
  updateId!: Generated<string>;
}
