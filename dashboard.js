/**
 * Dashboard Server — with Remote Access
 * Supports local network access and internet tunneling.
 * Protected with password authentication.
 */

const express = require('express');
const path = require('path');
const Database = require('better-sqlite3');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');

// ── Configuration ─────────────────────────────────────────────
const PORT = 7749;
const DB_PATH = path.join(__dirname, 'data', 'monitor.db');
const CAPTURES_DIR = path.join(__dirname, 'data', 'captures');
const CONFIG_PATH = path.join(__dirname, 'data', 'config.json');

// Default credentials (change these!)
const DEFAULT_CONFIG = {
  username: 'admin',
  password: 'shot@2026',
  enableTunnel: false,
  tunnelSubdomain: '',
  sessionSecret: crypto.randomBytes(32).toString('hex'),
};

// Load or create config
function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      return { ...DEFAULT_CONFIG, ...JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) };
    }
  } catch (e) { /* ignore */ }
  // Ensure data dir exists
  const dataDir = path.join(__dirname, 'data');
  if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(DEFAULT_CONFIG, null, 2));
  return { ...DEFAULT_CONFIG };
}

const config = loadConfig();
const app = express();

// ── Session tokens (in-memory) ────────────────────────────────
const activeSessions = new Map();

function generateToken() {
  return crypto.randomBytes(48).toString('hex');
}

function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader) return cookies;
  cookieHeader.split(';').forEach(c => {
    const [key, ...val] = c.trim().split('=');
    if (key) cookies[key.trim()] = val.join('=').trim();
  });
  return cookies;
}

// ── Auth middleware ────────────────────────────────────────────
function authMiddleware(req, res, next) {
  // Allow login page and login API without auth
  if (req.path === '/login' || req.path === '/api/login') {
    return next();
  }

  const cookies = parseCookies(req.headers.cookie);
  const token = cookies['session_token'];

  if (token && activeSessions.has(token)) {
    const session = activeSessions.get(token);
    // Check if session is still valid (24h)
    if (Date.now() - session.created < 24 * 60 * 60 * 1000) {
      return next();
    }
    activeSessions.delete(token);
  }

  // Not authenticated
  if (req.path.startsWith('/api/')) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  return res.redirect('/login');
}

// ── App setup ─────────────────────────────────────────────────
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Login page (no auth required)
app.get('/login', (req, res) => {
  res.send(getLoginHTML());
});

// Login API
app.post('/api/login', (req, res) => {
  const { username, password } = req.body;
  if (username === config.username && password === config.password) {
    const token = generateToken();
    activeSessions.set(token, { created: Date.now(), ip: req.ip });
    res.setHeader('Set-Cookie', `session_token=${token}; Path=/; HttpOnly; Max-Age=86400; SameSite=Strict`);
    return res.json({ success: true });
  }
  return res.status(401).json({ error: 'Invalid credentials' });
});

// Logout
app.get('/logout', (req, res) => {
  const cookies = parseCookies(req.headers.cookie);
  if (cookies['session_token']) activeSessions.delete(cookies['session_token']);
  res.setHeader('Set-Cookie', 'session_token=; Path=/; HttpOnly; Max-Age=0');
  res.redirect('/login');
});

// Apply auth to everything else
app.use(authMiddleware);

// ── Serve static files ────────────────────────────────────────
app.use('/static', express.static(path.join(__dirname, 'public')));
app.use('/captures', express.static(CAPTURES_DIR));

// ── API: Get captures ─────────────────────────────────────────
app.get('/api/captures', (req, res) => {
  try {
    const db = new Database(DB_PATH, { readonly: true });
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 50;
    const offset = (page - 1) * limit;
    const date = req.query.date || null;
    const search = req.query.search || null;

    let whereClauses = [];
    const params = [];

    if (date) {
      whereClauses.push("timestamp LIKE ?");
      params.push(`${date}%`);
    }

    if (search) {
      whereClauses.push("ocr_text LIKE ?");
      params.push(`%${search}%`);
    }

    let whereClause = whereClauses.length > 0 ? "WHERE " + whereClauses.join(" AND ") : "";

    const countStmt = db.prepare(`SELECT COUNT(*) as total FROM captures ${whereClause}`);
    const total = countStmt.get(...params).total;

    let query = `SELECT id, filename, thumbnail, timestamp, timestamp_unix, file_size, width, height, substr(ocr_text, 1, 100) as ocr_text_preview, ocr_text FROM captures ${whereClause} ORDER BY timestamp_unix DESC LIMIT ? OFFSET ?`;
    params.push(limit, offset);
    let captures = db.prepare(query).all(...params);

    // Filter by hour range if provided
    const startHour = req.query.startHour !== undefined ? parseInt(req.query.startHour) : null;
    const endHour = req.query.endHour !== undefined ? parseInt(req.query.endHour) : null;
    if (startHour !== null && endHour !== null) {
      captures = captures.filter(cap => {
        const hour = new Date(cap.timestamp).getHours();
        return startHour <= endHour
          ? (hour >= startHour && hour <= endHour)
          : (hour >= startHour || hour <= endHour);
      });
    }

    db.close();
    res.json({ captures, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── API: Get available dates ──────────────────────────────────
app.get('/api/dates', (req, res) => {
  try {
    const db = new Database(DB_PATH, { readonly: true });
    const dates = db.prepare(`
      SELECT DISTINCT substr(timestamp, 1, 10) as date, COUNT(*) as count
      FROM captures GROUP BY date ORDER BY date DESC
    `).all();
    db.close();
    res.json(dates);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── API: Get stats ────────────────────────────────────────────
app.get('/api/stats', (req, res) => {
  try {
    const db = new Database(DB_PATH, { readonly: true });
    const totalCaptures = db.prepare('SELECT COUNT(*) as count FROM captures').get().count;
    const totalSize = db.prepare('SELECT SUM(file_size) as size FROM captures').get().size || 0;
    const firstCapture = db.prepare('SELECT timestamp FROM captures ORDER BY timestamp_unix ASC LIMIT 1').get();
    const lastCapture = db.prepare('SELECT timestamp FROM captures ORDER BY timestamp_unix DESC LIMIT 1').get();
    const hourlyActivity = db.prepare(`
      SELECT CAST(strftime('%H', timestamp) AS INTEGER) as hour, COUNT(*) as count
      FROM captures GROUP BY hour ORDER BY hour
    `).all();
    db.close();
    res.json({
      totalCaptures, totalSizeMB: (totalSize / (1024 * 1024)).toFixed(2),
      firstCapture: firstCapture?.timestamp || null, lastCapture: lastCapture?.timestamp || null,
      hourlyActivity,
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── API: Delete a capture ─────────────────────────────────────
app.delete('/api/captures/:id', (req, res) => {
  try {
    const db = new Database(DB_PATH);
    const capture = db.prepare('SELECT * FROM captures WHERE id = ?').get(req.params.id);
    if (!capture) { db.close(); return res.status(404).json({ error: 'Not found' }); }
    try {
      const fullPath = path.join(CAPTURES_DIR, capture.filename);
      const thumbPath = path.join(CAPTURES_DIR, capture.thumbnail);
      if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
      if (fs.existsSync(thumbPath)) fs.unlinkSync(thumbPath);
    } catch (e) { /* ignore */ }
    db.prepare('DELETE FROM captures WHERE id = ?').run(req.params.id);
    db.close();
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── API: Connection info ──────────────────────────────────────
app.get('/api/info', (req, res) => {
  res.json({ localIPs: getLocalIPs(), port: PORT, tunnelEnabled: config.enableTunnel });
});

// ── Serve dashboard ───────────────────────────────────────────
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// ── Helper: Get local network IPs ─────────────────────────────
function getLocalIPs() {
  const interfaces = os.networkInterfaces();
  const ips = [];
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        ips.push({ name, address: iface.address });
      }
    }
  }
  return ips;
}

// ── Login page HTML ───────────────────────────────────────────
function getLoginHTML() {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"><title>Login — Monitor</title>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
<style>
*{margin:0;padding:0;box-sizing:border-box}
body{font-family:'Inter',sans-serif;background:#0a0a0f;color:#e8e8f0;min-height:100vh;display:flex;align-items:center;justify-content:center}
.login-card{background:#1a1a26;border:1px solid #2a2a3a;border-radius:16px;padding:40px;width:100%;max-width:400px;box-shadow:0 20px 60px rgba(0,0,0,0.5)}
.login-card h1{font-size:24px;margin-bottom:8px;text-align:center}
.login-card p{color:#8888a0;font-size:13px;text-align:center;margin-bottom:32px}
.field{margin-bottom:20px}
.field label{display:block;font-size:12px;color:#8888a0;text-transform:uppercase;letter-spacing:1px;margin-bottom:6px}
.field input{width:100%;padding:12px 16px;background:#12121a;border:1px solid #2a2a3a;border-radius:10px;color:#e8e8f0;font-size:14px;font-family:inherit;transition:border 0.2s}
.field input:focus{outline:none;border-color:#6c5ce7}
.btn{width:100%;padding:14px;background:linear-gradient(135deg,#6c5ce7,#a29bfe);border:none;border-radius:10px;color:#fff;font-size:15px;font-weight:600;cursor:pointer;font-family:inherit;transition:transform 0.2s,box-shadow 0.2s}
.btn:hover{transform:translateY(-1px);box-shadow:0 8px 24px rgba(108,92,231,0.4)}
.error{color:#e17055;font-size:13px;text-align:center;margin-top:16px;display:none}
.logo-icon{text-align:center;font-size:48px;margin-bottom:16px}
</style></head><body>
<div class="login-card">
<div class="logo-icon">🔒</div>
<h1>Monitor Dashboard</h1>
<p>Enter credentials to access screenshots</p>
<form id="loginForm">
<div class="field"><label>Username</label><input type="text" id="username" autocomplete="username" required></div>
<div class="field"><label>Password</label><input type="password" id="password" autocomplete="current-password" required></div>
<button type="submit" class="btn">Sign In</button>
<div class="error" id="error">Invalid username or password</div>
</form>
</div>
<script>
document.getElementById('loginForm').addEventListener('submit', async(e)=>{
e.preventDefault();
const r=await fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},
body:JSON.stringify({username:document.getElementById('username').value,password:document.getElementById('password').value})});
if(r.ok){window.location.href='/'}else{document.getElementById('error').style.display='block'}});
</script></body></html>`;
}

// ── Start server ──────────────────────────────────────────────
const server = app.listen(PORT, '0.0.0.0', async () => {
  const ips = getLocalIPs();
  console.log(`\n╔══════════════════════════════════════════════════╗`);
  console.log(`║   📸  Screenshot Monitor Dashboard               ║`);
  console.log(`╠══════════════════════════════════════════════════╣`);
  console.log(`║   Local:    http://localhost:${PORT}                ║`);
  ips.forEach(ip => {
    const padded = `http://${ip.address}:${PORT}`.padEnd(35);
    console.log(`║   Network:  ${padded}║`);
  });
  console.log(`║                                                  ║`);
  console.log(`║   Login:    ${config.username} / ${config.password.padEnd(28)}║`);
  console.log(`╚══════════════════════════════════════════════════╝\n`);

  // Start tunnel if enabled via CLI flag
  if (process.argv.includes('--tunnel') || config.enableTunnel) {
    startTunnel();
  } else {
    console.log('  💡 To enable internet access, run: node dashboard.js --tunnel\n');
  }
});

// ── Tunnel for remote access ──────────────────────────────────
async function startTunnel() {
  try {
    const localtunnel = require('localtunnel');
    const opts = { port: PORT };
    if (config.tunnelSubdomain) opts.subdomain = config.tunnelSubdomain;

    console.log('  🌐 Starting internet tunnel...');
    const tunnel = await localtunnel(opts);

    console.log(`\n  ╔════════════════════════════════════════════════╗`);
    console.log(`  ║   🌍 REMOTE ACCESS ENABLED                     ║`);
    console.log(`  ║   URL: ${tunnel.url.padEnd(40)}║`);
    console.log(`  ╚════════════════════════════════════════════════╝\n`);
    console.log(`  Open this URL from your phone or any device!\n`);

    tunnel.on('close', () => {
      console.log('  ⚠️  Tunnel closed. Restarting...');
      setTimeout(startTunnel, 3000);
    });

    tunnel.on('error', (err) => {
      console.error('  ❌ Tunnel error:', err.message);
    });
  } catch (err) {
    console.error('  ❌ Failed to start tunnel:', err.message);
  }
}
