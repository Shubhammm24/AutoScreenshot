/**
 * Screenshot Capture Service
 * Runs silently in the background, captures screenshots at intervals,
 * compresses and stores them with timestamps.
 */

const fs = require('fs');
const path = require('path');
const screenshot = require('screenshot-desktop');
const sharp = require('sharp');
const Database = require('better-sqlite3');

// ── Configuration ──────────────────────────────────────────────
const CONFIG = {
  captureIntervalMs: 60 * 1000,        // Capture every 30 seconds
  screenshotsDir: path.join(__dirname, 'data', 'captures'),
  dbPath: path.join(__dirname, 'data', 'monitor.db'),
  imageQuality: 60,                     // JPEG quality (lower = smaller files)
  maxStorageDays: 7,                    // Auto-delete after 7 days
  thumbnailWidth: 400,                  // Thumbnail width
};

// ── Ensure directories exist ───────────────────────────────────
function ensureDirs() {
  const dirs = [
    path.join(__dirname, 'data'),
    CONFIG.screenshotsDir,
    path.join(CONFIG.screenshotsDir, 'thumbs'),
  ];
  dirs.forEach(dir => {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  });
}

// ── Database setup ─────────────────────────────────────────────
function initDb() {
  const db = new Database(CONFIG.dbPath);
  db.pragma('journal_mode = WAL');

  db.exec(`
    CREATE TABLE IF NOT EXISTS captures (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      filename TEXT NOT NULL,
      thumbnail TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      timestamp_unix INTEGER NOT NULL,
      file_size INTEGER DEFAULT 0,
      width INTEGER DEFAULT 0,
      height INTEGER DEFAULT 0
    );

    CREATE INDEX IF NOT EXISTS idx_timestamp ON captures(timestamp_unix DESC);
  `);

  return db;
}

// ── Capture screenshot ─────────────────────────────────────────
async function captureScreen(db) {
  try {
    const now = new Date();
    const timestamp = now.toISOString();
    const dateFolder = now.toISOString().split('T')[0]; // YYYY-MM-DD
    const filename = `cap_${now.getTime()}.jpg`;
    const thumbFilename = `thumb_${now.getTime()}.jpg`;

    // Create date subfolder
    const datePath = path.join(CONFIG.screenshotsDir, dateFolder);
    const thumbPath = path.join(CONFIG.screenshotsDir, 'thumbs');
    if (!fs.existsSync(datePath)) fs.mkdirSync(datePath, { recursive: true });

    // Capture
    const imgBuffer = await screenshot({ format: 'png' });

    // Get dimensions
    const metadata = await sharp(imgBuffer).metadata();

    // Compress full image
    const fullPath = path.join(datePath, filename);
    await sharp(imgBuffer)
      .jpeg({ quality: CONFIG.imageQuality })
      .toFile(fullPath);

    // Create thumbnail
    const thumbFullPath = path.join(thumbPath, thumbFilename);
    await sharp(imgBuffer)
      .resize(CONFIG.thumbnailWidth)
      .jpeg({ quality: 50 })
      .toFile(thumbFullPath);

    const stats = fs.statSync(fullPath);

    // Store in database
    const stmt = db.prepare(`
      INSERT INTO captures (filename, thumbnail, timestamp, timestamp_unix, file_size, width, height)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    stmt.run(
      `${dateFolder}/${filename}`,
      `thumbs/${thumbFilename}`,
      timestamp,
      Math.floor(now.getTime() / 1000),
      stats.size,
      metadata.width || 0,
      metadata.height || 0
    );

    console.log(`[${timestamp}] Captured: ${filename} (${(stats.size / 1024).toFixed(1)} KB)`);
  } catch (err) {
    // Silently continue on error (e.g., locked screen)
    console.error(`[ERROR] Capture failed: ${err.message}`);
  }
}

// ── Cleanup old captures ───────────────────────────────────────
function cleanupOld(db) {
  const cutoff = Math.floor(Date.now() / 1000) - (CONFIG.maxStorageDays * 86400);

  const oldCaptures = db.prepare('SELECT * FROM captures WHERE timestamp_unix < ?').all(cutoff);

  oldCaptures.forEach(cap => {
    try {
      const fullPath = path.join(CONFIG.screenshotsDir, cap.filename);
      const thumbPath = path.join(CONFIG.screenshotsDir, cap.thumbnail);
      if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
      if (fs.existsSync(thumbPath)) fs.unlinkSync(thumbPath);
    } catch (e) { /* ignore */ }
  });

  if (oldCaptures.length > 0) {
    db.prepare('DELETE FROM captures WHERE timestamp_unix < ?').run(cutoff);
    console.log(`[CLEANUP] Removed ${oldCaptures.length} old captures`);
  }

  // Remove empty date folders
  try {
    const entries = fs.readdirSync(CONFIG.screenshotsDir, { withFileTypes: true });
    entries.forEach(entry => {
      if (entry.isDirectory() && entry.name !== 'thumbs') {
        const dirPath = path.join(CONFIG.screenshotsDir, entry.name);
        const files = fs.readdirSync(dirPath);
        if (files.length === 0) fs.rmdirSync(dirPath);
      }
    });
  } catch (e) { /* ignore */ }
}

// ── Main ───────────────────────────────────────────────────────
async function main() {
  console.log('=== Screenshot Monitor Service Started ===');
  console.log(`Capture interval: ${CONFIG.captureIntervalMs / 1000}s`);
  console.log(`Storage: ${CONFIG.screenshotsDir}`);
  console.log(`Retention: ${CONFIG.maxStorageDays} days`);

  ensureDirs();
  const db = initDb();

  // Initial capture
  await captureScreen(db);

  // Schedule periodic captures
  setInterval(() => captureScreen(db), CONFIG.captureIntervalMs);

  // Cleanup once per hour
  setInterval(() => cleanupOld(db), 60 * 60 * 1000);

  // Handle graceful shutdown
  process.on('SIGINT', () => {
    console.log('\n=== Monitor Service Stopped ===');
    db.close();
    process.exit(0);
  });

  process.on('SIGTERM', () => {
    db.close();
    process.exit(0);
  });
}

main().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});
