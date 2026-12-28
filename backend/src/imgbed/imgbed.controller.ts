import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { IsIn, IsOptional } from 'class-validator';
import { ImgBedRunResult, ImgBedService, ImgBedStatus } from './imgbed.service';

export class ImgBedActionDto {
  @IsOptional()
  @IsIn(['start', 'stop', 'restart'])
  action?: 'start' | 'stop' | 'restart';
}

/**
 * 图床服务（img-bed-service）状态与生命周期管理：
 *   GET  /api/imgbed/status   探活状态 + 上传配置
 *   POST /api/imgbed/start    启动（必要时自动拉起）
 *   POST /api/imgbed/stop     停止
 *   POST /api/imgbed/restart  重启
 */
@Controller('imgbed')
export class ImgBedController {
  constructor(private readonly imgBed: ImgBedService) {}

  @Get('status')
  status(): Promise<ImgBedStatus> {
    return this.imgBed.getStatus();
  }

  @Post('start')
  @HttpCode(200)
  start(): Promise<ImgBedRunResult> {
    return this.imgBed.start();
  }

  @Post('stop')
  @HttpCode(200)
  stop(): Promise<ImgBedRunResult> {
    return this.imgBed.stop();
  }

  @Post('restart')
  @HttpCode(200)
  restart(): Promise<ImgBedRunResult> {
    return this.imgBed.restart();
  }
}
