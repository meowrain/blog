// Runs before the test framework and before any src/ module is imported, which
// matters because constants.ts reads the content directories at import time.
// A plain .js file (not .ts) so nothing here ends up in dist.
//
// Every content root is redirected to a temporary copy created from the real
// repository content, so tests exercise realistic files (friends with quotes in
// their names, notes with unlockAt, ...) while never touching the repository.
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'blog-backend-test-'));

/** Copy a directory if it exists; otherwise create an empty one. */
function copyOrEmpty(source, target) {
  fs.mkdirSync(target, { recursive: true });
  if (!fs.existsSync(source)) {
    return;
  }
  try {
    fs.cpSync(source, target, { recursive: true });
  } catch {
    // A partially copied directory is still usable: mkdir kept it present.
  }
}

const backendRoot = path.resolve(__dirname, '..');
const siteRoot = path.resolve(backendRoot, '..');

const contentRoot = path.join(root, 'content');
copyOrEmpty(path.join(siteRoot, 'src', 'content', 'posts'), path.join(contentRoot, 'posts'));
copyOrEmpty(path.join(siteRoot, 'src', 'content', 'notes'), path.join(contentRoot, 'notes'));
copyOrEmpty(path.join(siteRoot, 'src', 'content', 'projects'), path.join(contentRoot, 'projects'));
copyOrEmpty(path.join(siteRoot, 'src', 'content', 'about'), path.join(contentRoot, 'about'));
copyOrEmpty(path.join(siteRoot, 'src', 'data', 'friends'), path.join(contentRoot, 'friends'));
copyOrEmpty(path.join(siteRoot, 'src', 'data', 'sponsors'), path.join(contentRoot, 'sponsors'));
fs.copyFileSync(
  path.join(siteRoot, 'src', 'config.ts'),
  path.join(contentRoot, 'config.ts'),
);
fs.mkdirSync(path.join(root, 'backups'), { recursive: true });

process.env.NODE_ENV = 'test';
process.env.BLOG_ROOT = contentRoot;
process.env.POSTS_DIR = path.join(contentRoot, 'posts');
process.env.NOTES_DIR = path.join(contentRoot, 'notes');
process.env.PROJECTS_DIR = path.join(contentRoot, 'projects');
process.env.ABOUT_DIR = path.join(contentRoot, 'about');
process.env.FRIENDS_DIR = path.join(contentRoot, 'friends');
process.env.SPONSORS_DIR = path.join(contentRoot, 'sponsors');
process.env.CONFIG_FILE = path.join(contentRoot, 'config.ts');
process.env.BACKUPS_DIR = path.join(root, 'backups');
// Empty token means the auth middleware is a no-op, so specs can call services
// and controllers without threading a bearer token through every call.
process.env.API_TOKEN = '';
process.env.BACKUP_PRUNE_ENABLED = 'false';

// Jest workers exit without running afterEach once the last suite finishes.
process.on('exit', () => {
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch {
    // Best effort: the OS reclaims the temp directory anyway.
  }
});
