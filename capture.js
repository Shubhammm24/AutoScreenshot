/**
 * Screenshot Capture Service
 * Runs silently in the background, captures screenshots at intervals,
 * compresses, extracts text via OCR, uploads to Cloud, and checks for duplicates.
 */

const fs = require('fs');
const path = require('path');
const screenshot = require('screenshot-desktop');
const sharp = require('sharp');
const Database = require('better-sqlite3');
const Tesseract = require('tesseract.js');
const notifier = require('node-notifier');
const pixelmatch = require('pixelmatch');
const { S3Client, PutObjectCommand } = require('@aws-sdk/client-s3');

// ── Configuration ──────────────────────────────────────────────
const CONFIG = {
  captureIntervalMs: 60 * 1000,        // Capture every 60 seconds
  screenshotsDir: path.join(__dirname, 'data', 'captures'),
  dbPath: path.join(__dirname, 'data', 'monitor.db'),
  imageQuality: 60,                     // JPEG quality (lower = smaller files)
  maxStorageDays: 7,                    // Auto-delete after 7 days
  thumbnailWidth: 400,                  // Thumbnail width
  enableSmartIntervals: true,           // Skip idle screens
  enableS3Upload: false,                // Set to true to enable Cloud Storage
  s3Config: {
    region: 'us-east-1',
    credentials: { accessKeyId: '', secretAccessKey: '' },
    bucket: 'my-monitor-bucket'
  }
};

let lastImageRaw = null;
let lastImageWidth = 0;
let lastImageHeight = 0;

let s3Client = null;
if (CONFIG.enableS3Upload && CONFIG.s3Config.credentials.accessKeyId) {
  s3Client = new S3Client(CONFIG.s3Config);
}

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
      height INTEGER DEFAULT 0,
      ocr_text TEXT DEFAULT ''
    );

    CREATE INDEX IF NOT EXISTS idx_timestamp ON captures(timestamp_unix DESC);
  `);

  try {
    db.exec("ALTER TABLE captures ADD COLUMN ocr_text TEXT DEFAULT ''");
  } catch (e) {
    // Ignore if column already exists
  }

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

    // Diffing / Smart Intervals
    const { data: rawData, info: metadata } = await sharp(imgBuffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const width = metadata.width;
    const height = metadata.height;

    if (CONFIG.enableSmartIntervals && lastImageRaw && lastImageWidth === width && lastImageHeight === height) {
      const numDiffPixels = pixelmatch(lastImageRaw, rawData, null, width, height, { threshold: 0.1 });
      const diffPercentage = (numDiffPixels / (width * height)) * 100;
      if (diffPercentage < 1) { // Less than 1% difference, screen is idle
        console.log(`[${timestamp}] Skipped: Screen idle (diff: ${diffPercentage.toFixed(2)}%)`);
        return; // Skip saving
      }
    }

    lastImageRaw = rawData;
    lastImageWidth = width;
    lastImageHeight = height;

    // Visual Notification (Transparency Feature)
    notifier.notify({
      title: 'Screenshot Monitor',
      message: 'Captured new screen activity.',
      icon: path.join(__dirname, 'public', 'favicon.ico'),
      sound: false,
      wait: false
    });

    // OCR Text Extraction
    console.log(`[${timestamp}] Processing capture & extracting text...`);
    let ocrText = '';
    try {
      const { data: { text } } = await Tesseract.recognize(imgBuffer, 'eng', { logger: () => {} });
      ocrText = text.trim();
    } catch (ocrErr) {
      console.error(`[ERROR] OCR failed: ${ocrErr.message}`);
    }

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

    // S3 Cloud Storage Integration
    if (s3Client) {
      const fileStream = fs.createReadStream(fullPath);
      await s3Client.send(new PutObjectCommand({
        Bucket: CONFIG.s3Config.bucket,
        Key: \`\${dateFolder}/\${filename}\`,
        Body: fileStream,
        ContentType: 'image/jpeg'
      })).then(() => console.log('Uploaded to S3')).catch(e => console.error('S3 Upload failed:', e.message));
    }

    // Store in database
    const stmt = db.prepare(`
      INSERT INTO captures (filename, thumbnail, timestamp, timestamp_unix, file_size, width, height, ocr_text)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    stmt.run(
      `${dateFolder}/${filename}`,
      `thumbs/${thumbFilename}`,
      timestamp,
      Math.floor(now.getTime() / 1000),
      stats.size,
      width,
      height,
      ocrText
    );

    console.log(`[${timestamp}] Captured: ${filename} (${(stats.size / 1024).toFixed(1)} KB) | OCR: ${ocrText.length} chars`);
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
