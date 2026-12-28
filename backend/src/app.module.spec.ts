import { Test } from '@nestjs/testing';
import { AppModule } from './app.module';
import { AppController } from './app.controller';
import { ArticlesController } from './articles/articles.controller';
import { NotesController } from './notes/notes.controller';
import { ProjectsController } from './projects/projects.controller';
import { AboutController } from './about/about.controller';
import { FriendsController } from './friends/friends.controller';
import { SponsorsController } from './sponsors/sponsors.controller';
import { SiteConfigController } from './site-config/site-config.controller';
import { DashboardController } from './dashboard/dashboard.controller';
import { LintController } from './lint/lint.controller';
import { UploadsController } from './uploads/uploads.controller';
import { ImgBedController } from './imgbed/imgbed.controller';

/**
 * Guards the DI wiring: every new module's providers resolve through
 * CommonModule's area-scoped FileService tokens.
 */
describe('AppModule wiring', () => {
  let app: Awaited<
    ReturnType<ReturnType<typeof Test.createTestingModule>['compile']>
  >;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef;
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it.each([
    AppController,
    ArticlesController,
    NotesController,
    ProjectsController,
    AboutController,
    FriendsController,
    SponsorsController,
    SiteConfigController,
    DashboardController,
    LintController,
    UploadsController,
    ImgBedController,
  ])('resolves %p', (controller) => {
    expect(app.get(controller)).toBeDefined();
  });
});
