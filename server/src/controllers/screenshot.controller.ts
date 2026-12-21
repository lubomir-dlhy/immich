import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Endpoint, HistoryBuilder } from 'src/decorators.js';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import {
  ScreenshotAssetParamDto,
  ScreenshotBulkUpdateDto,
  ScreenshotListResponseDto,
  ScreenshotOverviewResponseDto,
  ScreenshotResponseDto,
  ScreenshotReviewDto,
  ScreenshotSearchDto,
  ScreenshotTopicCreateDto,
  ScreenshotTopicMergeDto,
  ScreenshotTopicResponseDto,
  ScreenshotTopicUpdateDto,
  ScreenshotUpdateDto,
} from 'src/dtos/screenshot.dto.js';
import { ApiTag, Permission } from 'src/enum.js';
import { Auth, Authenticated } from 'src/middleware/auth.guard.js';
import { ScreenshotService } from 'src/services/screenshot.service.js';
import { UUIDParamDto } from 'src/validation.js';

const history = () => HistoryBuilder.v4().alpha('v4.0.0');

@ApiTags(ApiTag.Screenshots)
@Controller('screenshots')
export class ScreenshotController {
  constructor(private service: ScreenshotService) {}

  @Get()
  @Authenticated({ permission: Permission.ScreenshotRead })
  @Endpoint({
    summary: 'Search screenshots',
    description: 'Retrieve analysed screenshots of the current user, newest first, filtered by state, topic and text.',
    history: history(),
  })
  searchScreenshots(@Auth() auth: AuthDto, @Query() dto: ScreenshotSearchDto): Promise<ScreenshotListResponseDto> {
    return this.service.search(auth, dto);
  }

  @Put()
  @Authenticated({ permission: Permission.ScreenshotUpdate })
  @HttpCode(HttpStatus.NO_CONTENT)
  @Endpoint({
    summary: 'Update the state of screenshots',
    description: 'Set the triage state of multiple screenshots at once.',
    history: history(),
  })
  updateScreenshots(@Auth() auth: AuthDto, @Body() dto: ScreenshotBulkUpdateDto): Promise<void> {
    return this.service.updateAll(auth, dto);
  }

  @Get('overview')
  @Authenticated({ permission: Permission.ScreenshotRead })
  @Endpoint({
    summary: 'Get the screenshot overview',
    description: 'Retrieve whether screenshot analysis is enabled, the number of screenshots per state and all topics.',
    history: history(),
  })
  getScreenshotOverview(@Auth() auth: AuthDto): Promise<ScreenshotOverviewResponseDto> {
    return this.service.getOverview(auth);
  }

  @Get('review')
  @Authenticated({ permission: Permission.ScreenshotRead })
  @Endpoint({
    summary: 'Get screenshots to revisit',
    description:
      'Retrieve a daily changing selection of screenshots saved for later or still in the inbox that are older than two days.',
    history: history(),
  })
  getScreenshotsForReview(@Auth() auth: AuthDto, @Query() dto: ScreenshotReviewDto): Promise<ScreenshotResponseDto[]> {
    return this.service.getReview(auth, dto);
  }

  @Post('topics')
  @Authenticated({ permission: Permission.ScreenshotTopicCreate })
  @Endpoint({
    summary: 'Create a screenshot topic',
    description: 'Create a topic that screenshots can be assigned to.',
    history: history(),
  })
  createScreenshotTopic(
    @Auth() auth: AuthDto,
    @Body() dto: ScreenshotTopicCreateDto,
  ): Promise<ScreenshotTopicResponseDto> {
    return this.service.createTopic(auth, dto);
  }

  @Put('topics/:id')
  @Authenticated({ permission: Permission.ScreenshotTopicUpdate })
  @Endpoint({
    summary: 'Update a screenshot topic',
    description: 'Rename a topic, change its icon or move it under another top-level topic.',
    history: history(),
  })
  updateScreenshotTopic(
    @Auth() auth: AuthDto,
    @Param() { id }: UUIDParamDto,
    @Body() dto: ScreenshotTopicUpdateDto,
  ): Promise<ScreenshotTopicResponseDto> {
    return this.service.updateTopic(auth, id, dto);
  }

  @Delete('topics/:id')
  @Authenticated({ permission: Permission.ScreenshotTopicDelete })
  @HttpCode(HttpStatus.NO_CONTENT)
  @Endpoint({
    summary: 'Delete a screenshot topic',
    description: 'Delete a topic. Screenshots in the topic are kept.',
    history: history(),
  })
  deleteScreenshotTopic(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto): Promise<void> {
    return this.service.deleteTopic(auth, id);
  }

  @Post('topics/:id/merge')
  @Authenticated({ permission: Permission.ScreenshotTopicUpdate })
  @HttpCode(HttpStatus.OK)
  @Endpoint({
    summary: 'Merge screenshot topics',
    description: 'Move the screenshots of the given topics into this topic and delete the given topics.',
    history: history(),
  })
  mergeScreenshotTopics(
    @Auth() auth: AuthDto,
    @Param() { id }: UUIDParamDto,
    @Body() dto: ScreenshotTopicMergeDto,
  ): Promise<ScreenshotTopicResponseDto> {
    return this.service.mergeTopics(auth, id, dto);
  }

  @Post('topics/:id/analyze')
  @Authenticated({ permission: Permission.ScreenshotTopicUpdate })
  @HttpCode(HttpStatus.NO_CONTENT)
  @Endpoint({
    summary: 'Analyse the screenshots of a topic again',
    description:
      'Queue analysis for every screenshot in the topic and its subtopics, so they are sorted into subtopics. Screenshots whose topics were edited by hand keep their topics.',
    history: history(),
  })
  analyzeScreenshotTopic(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto): Promise<void> {
    return this.service.analyzeTopic(auth, id);
  }

  @Get(':assetId')
  @Authenticated({ permission: Permission.ScreenshotRead })
  @Endpoint({
    summary: 'Get a screenshot',
    description: 'Retrieve the screenshot analysis of an asset. Responds with 404 when the asset is not a screenshot.',
    history: history(),
  })
  getScreenshot(@Auth() auth: AuthDto, @Param() { assetId }: ScreenshotAssetParamDto): Promise<ScreenshotResponseDto> {
    return this.service.get(auth, assetId);
  }

  @Put(':assetId')
  @Authenticated({ permission: Permission.ScreenshotUpdate })
  @Endpoint({
    summary: 'Update a screenshot',
    description: 'Change the triage state of a screenshot or replace its topics.',
    history: history(),
  })
  updateScreenshot(
    @Auth() auth: AuthDto,
    @Param() { assetId }: ScreenshotAssetParamDto,
    @Body() dto: ScreenshotUpdateDto,
  ): Promise<ScreenshotResponseDto> {
    return this.service.update(auth, assetId, dto);
  }

  @Delete(':assetId')
  @Authenticated({ permission: Permission.ScreenshotUpdate })
  @HttpCode(HttpStatus.NO_CONTENT)
  @Endpoint({
    summary: 'Remove a screenshot',
    description:
      'Remove an asset from the screenshots without deleting it. It stays out of later analysis runs until it is analysed again on request.',
    history: history(),
  })
  removeScreenshot(@Auth() auth: AuthDto, @Param() { assetId }: ScreenshotAssetParamDto): Promise<void> {
    return this.service.remove(auth, assetId);
  }

  @Post(':assetId/analyze')
  @Authenticated({ permission: Permission.ScreenshotUpdate })
  @HttpCode(HttpStatus.NO_CONTENT)
  @Endpoint({
    summary: 'Analyse an asset as a screenshot',
    description: 'Queue screenshot analysis for an image, skipping the cheap screenshot detection.',
    history: history(),
  })
  analyzeScreenshot(@Auth() auth: AuthDto, @Param() { assetId }: ScreenshotAssetParamDto): Promise<void> {
    return this.service.analyze(auth, assetId);
  }
}
