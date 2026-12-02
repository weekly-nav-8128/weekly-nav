'use strict';

const http = require('http');
const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');

let mysql;
try {
  mysql = require('mysql2/promise');
} catch (err) {
  console.error('缺少依赖 mysql2，请先执行：npm install');
  process.exit(1);
}

function parseDatabaseUrl(raw) {
  if (!raw) return null;
  const u = new URL(raw);
  if (!/^mysql/.test(u.protocol)) throw new Error('DATABASE_URL 必须是 mysql:// 连接串');
  return {
    host: decodeURIComponent(u.hostname),
    port: Number(u.port || 3306),
    user: decodeURIComponent(u.username || ''),
    password: decodeURIComponent(u.password || ''),
    database: decodeURIComponent(u.pathname.replace(/^\//, '')),
    ssl: u.searchParams.get('ssl') === 'true' || /required/i.test(u.searchParams.get('sslmode') || '')
  };
}

const DATABASE_URL = parseDatabaseUrl(process.env.DATABASE_URL || '');
const ROOT = __dirname;
const PORT = Number(process.env.PORT || 8787);
const DB_HOST = process.env.DB_HOST || (DATABASE_URL && DATABASE_URL.host) || '127.0.0.1';
const DB_PORT = Number(process.env.DB_PORT || (DATABASE_URL && DATABASE_URL.port) || 3306);
const DB_USER = process.env.DB_USER || (DATABASE_URL && DATABASE_URL.user) || 'weekly';
const DB_PASSWORD = process.env.DB_PASSWORD || (DATABASE_URL && DATABASE_URL.password) || '';
const DB_NAME = process.env.DB_NAME || (DATABASE_URL && DATABASE_URL.database) || 'weekly_nav';
const DB_SSL = String(process.env.DB_SSL || (DATABASE_URL && DATABASE_URL.ssl) || 'false').toLowerCase() === 'true';
const ALLOW_PUBLIC_KEY_RETRIEVAL = String(process.env.ALLOW_PUBLIC_KEY_RETRIEVAL || 'true').toLowerCase() === 'true';
const SITE_USERNAME = process.env.SITE_USERNAME || 'weekly';
const SITE_PASSWORD = process.env.SITE_PASSWORD || '23457';
const SESSION_TTL_SECONDS = Number(process.env.SESSION_TTL_SECONDS || 86400);
const COOKIE_NAME = 'weekly_session';
const COOKIE_SECURE = String(process.env.COOKIE_SECURE || 'false').toLowerCase() === 'true';
const FETCH_TIMEOUT_MS = Number(process.env.FETCH_TIMEOUT_MS || 15000);
const MAX_FETCH_BYTES = Number(process.env.MAX_FETCH_BYTES || 4 * 1024 * 1024);
const MAX_ARTICLE_CHARS = Number(process.env.MAX_ARTICLE_CHARS || 16000);
const MAX_SEGMENT_CHARS = 440;
const MM_EMAIL = process.env.MM_EMAIL || 'weekly-nav@example.com';

let pool = null;
let dataMap = new Map();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon'
};

function json(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function text(res, status, msg) {
  const body = String(msg);
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

function safeRel(pathname) {
  let p;
  try {
    p = decodeURIComponent(pathname);
  } catch (_) {
    return null;
  }
  if (!p || p === '/') p = '/index.html';
  p = p.replace(/^\/+/, '');
  if (!p || p.includes('\0') || p.includes('\\') || p.split('/').includes('..')) return null;
  return p;
}

function isPublicFile(rel) {
  return rel === 'index.html' || rel === 'app.js' || rel === 'styles.css' ||
    rel === 'data.json' || rel === 'translations.json' || rel === 'favicon.ico' ||
    rel.startsWith('issues/') || rel.startsWith('origins/');
}

function isProtectedFile(rel) {
  return rel === 'data.json' || rel === 'translations.json' ||
    rel.startsWith('issues/') || rel.startsWith('origins/');
}

function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie || '';
  raw.split(';').forEach(part => {
    const i = part.indexOf('=');
    if (i < 0) return;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  });
  return out;
}

function buildCookie(token, maxAge, secure) {
  const flags = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`
  ];
  if (secure) flags.push('Secure');
  return flags.join('; ');
}

function requestIsSecure(req) {
  return COOKIE_SECURE || req.socket.encrypted ||
    String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase() === 'https';
}

async function getSession(req) {
  const token = parseCookies(req)[COOKIE_NAME];
  if (!token) return null;
  const [rows] = await pool.execute(
    'SELECT token, username, expires_at FROM auth_sessions WHERE token = ? AND expires_at > NOW() LIMIT 1',
    [token]
  );
  return rows[0] || null;
}

async function requireAuth(req, res) {
  const session = await getSession(req);
  if (!session) {
    json(res, 401, { error: '未登录或登录已过期' });
    return null;
  }
  return session;
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 2 * 1024 * 1024) throw new Error('请求体过大');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function initDb() {
  const baseConfig = {
    host: DB_HOST,
    port: DB_PORT,
    user: DB_USER,
    password: DB_PASSWORD,
    allowPublicKeyRetrieval: ALLOW_PUBLIC_KEY_RETRIEVAL,
    ...(DB_SSL ? { ssl: { rejectUnauthorized: false } } : {}),
    waitForConnections: true,
    connectionLimit: 10,
    charset: 'utf8mb4',
    timezone: '+08:00'
  };

  const bootstrap = mysql.createPool(baseConfig);
  const safeDbName = DB_NAME.replace(/`/g, '``');
  await bootstrap.query(`CREATE DATABASE IF NOT EXISTS \`${safeDbName}\` DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  await bootstrap.end();

  pool = mysql.createPool({ ...baseConfig, database: DB_NAME });
  await pool.query('SELECT 1');

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS site_auth (
      username VARCHAR(64) NOT NULL PRIMARY KEY,
      password_md5 CHAR(32) NOT NULL COMMENT '密码 MD5，由 MySQL MD5() 写入与核对',
      active TINYINT(1) NOT NULL DEFAULT 1,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.execute(
    'INSERT IGNORE INTO site_auth (username, password_md5, active) VALUES (?, MD5(?), 1)',
    [SITE_USERNAME, SITE_PASSWORD]
  );

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS auth_sessions (
      token CHAR(64) NOT NULL PRIMARY KEY,
      username VARCHAR(64) NOT NULL,
      expires_at DATETIME NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_auth_sessions_expire (expires_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS source_cache (
      id VARCHAR(64) NOT NULL PRIMARY KEY,
      content MEDIUMTEXT NOT NULL,
      source VARCHAR(64) NOT NULL DEFAULT '',
      fetched_at DATETIME NOT NULL,
      INDEX idx_source_cache_fetched (fetched_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS translation_cache (
      cache_key CHAR(32) NOT NULL PRIMARY KEY,
      langpair VARCHAR(32) NOT NULL,
      source_text TEXT NOT NULL,
      translated_text MEDIUMTEXT NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  console.log(`MySQL 已连接：${DB_USER}@${DB_HOST}:${DB_PORT}/${DB_NAME}`);
}

async function loadDataMap() {
  const raw = await fs.readFile(path.join(ROOT, 'data.json'), 'utf8');
  const data = JSON.parse(raw);
  dataMap = new Map();
  (data.e || []).forEach(a => {
    dataMap.set(String(a[0]), {
      id: String(a[0]),
      issue: a[1],
      title: a[3],
      url: a[5],
      lang: a[7]
    });
  });
  console.log(`已加载导航索引：${dataMap.size} 条`);
}

function decodeHtmlEntities(input) {
  const named = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
    hellip: '…', mdash: '—', ndash: '–', laquo: '«', raquo: '»'
  };
  return String(input).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, ent) => {
    const e = ent.toLowerCase();
    if (named[e] !== undefined) return named[e];
    if (e[0] === '#') {
      const n = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      if (!Number.isNaN(n)) {
        try { return String.fromCodePoint(n); } catch (_) { return m; }
      }
    }
    return m;
  });
}

function extractText(input, contentType) {
  let s = String(input || '');
  const looksHtml = /html|xml/i.test(contentType || '') || /<!doctype html|<html[\s>]/i.test(s.slice(0, 3000));
  if (looksHtml) {
    s = s.replace(/<script[\s\S]*?<\/script>/gi, '\n')
      .replace(/<style[\s\S]*?<\/style>/gi, '\n')
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, '\n')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|article|section|h[1-6]|li|blockquote|tr)>/gi, '\n')
      .replace(/<[^>]+>/g, ' ');
  }
  s = decodeHtmlEntities(s);
  return s.split('\n')
    .map(line => line.replace(/[ \t\r]+/g, ' ').trim())
    .filter(line => line.length > 1)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function isPrivateUrl(value) {
  let u;
  try { u = new URL(value); } catch (_) { return true; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return true;
  const h = u.hostname.toLowerCase();
  if (h === 'localhost' || h.endsWith('.localhost') || h === '::1') return true;
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) ||
      /^169\.254\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  return false;
}

async function fetchWithTimeout(url) {
  if (isPrivateUrl(url)) throw new Error('目标地址不允许访问');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8'
      }
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const declared = Number(res.headers.get('content-length') || 0);
    if (declared > MAX_FETCH_BYTES) throw new Error('页面过大');
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_FETCH_BYTES) throw new Error('页面过大');
    const contentType = res.headers.get('content-type') || '';
    const charset = (contentType.match(/charset=([\w-]+)/i) || [])[1];
    let textValue;
    try {
      textValue = charset && /gb|big5/i.test(charset)
        ? new TextDecoder(charset).decode(buf)
        : buf.toString('utf8');
    } catch (_) {
      textValue = buf.toString('utf8');
    }
    return { text: textValue, contentType };
  } finally {
    clearTimeout(timer);
  }
}

/* ---- 打包资源：原文快照 tar.gz、期号原文 JSON（云端只需少量文件） ---- */
let originsArchive = null;
async function loadOriginsArchive() {
  if (originsArchive) return originsArchive;
  originsArchive = new Map();
  const archivePath = path.join(ROOT, 'origins.tar.gz');
  const stat = await fs.stat(archivePath).catch(() => null);
  if (!stat || !stat.isFile()) return originsArchive;
  try {
    const raw = zlib.gunzipSync(await fs.readFile(archivePath));
    let offset = 0;
    while (offset + 512 <= raw.length) {
      const header = raw.subarray(offset, offset + 512);
      if (header.every(b => b === 0)) break;
      const name = header.subarray(0, 100).toString('utf8').replace(/\0[\s\S]*$/, '').trim();
      const sizeRaw = header.subarray(124, 136).toString('utf8').replace(/\0[\s\S]*$/, '').trim();
      const size = parseInt(sizeRaw, 8) || 0;
      const dataStart = offset + 512;
      if (name && size > 0) {
        originsArchive.set(path.basename(name), raw.subarray(dataStart, dataStart + size).toString('utf8'));
      }
      offset = dataStart + Math.ceil(size / 512) * 512;
    }
    console.log(`原文快照已加载：${originsArchive.size} 篇`);
  } catch (err) {
    console.error('原文快照解包失败：', err.message);
  }
  return originsArchive;
}

let issuesBundle = null;
async function loadIssuesBundle() {
  if (issuesBundle) return issuesBundle;
  try {
    issuesBundle = JSON.parse(await fs.readFile(path.join(ROOT, 'issues.json'), 'utf8'));
    console.log(`期号原文已加载：${Object.keys(issuesBundle).length} 期`);
  } catch (_) {
    issuesBundle = {};
  }
  return issuesBundle;
}

async function loadArticleText(entry) {
  const id = String(entry.id);
  const [cached] = await pool.execute(
    'SELECT content, source FROM source_cache WHERE id = ? AND fetched_at > DATE_SUB(NOW(), INTERVAL 30 DAY) LIMIT 1',
    [id]
  );
  if (cached.length && cached[0].content) {
    return { text: cached[0].content, source: cached[0].source || 'MySQL 原文缓存', cached: true };
  }

  let text = '';
  let source = '';

  const localPath = path.join(ROOT, 'origins', id + '.txt');
  const stat = await fs.stat(localPath).catch(() => null);
  if (stat && stat.isFile()) {
    text = await fs.readFile(localPath, 'utf8');
    if (text.trim().length >= 40) source = '站内原文快照';
  }

  if (!text || text.trim().length < 40) {
    const archive = await loadOriginsArchive();
    const snapshot = archive.get(id + '.txt');
    if (snapshot && snapshot.trim().length >= 40) {
      text = snapshot;
      source = '站内原文快照';
    }
  }

  if (!text || text.trim().length < 40) {
    const candidates = [];
    if (entry.url && !isPrivateUrl(entry.url)) candidates.push(entry.url);
    if (entry.url) candidates.push('https://r.jina.ai/' + entry.url);
    for (const url of candidates) {
      try {
        const fetched = await fetchWithTimeout(url);
        const extracted = extractText(fetched.text, fetched.contentType);
        if (extracted.length >= 40) {
          text = extracted;
          source = url.startsWith('https://r.jina.ai/') ? '服务端代理抓取（r.jina.ai）' : '服务端代理抓取';
          break;
        }
      } catch (_) {
        // 继续尝试下一个源
      }
    }
  }

  if (!text || text.trim().length < 40) return { text: '', source: '', cached: false };

  text = text.replace(/\r\n/g, '\n').trim().slice(0, MAX_ARTICLE_CHARS);
  await pool.execute(`
    INSERT INTO source_cache (id, content, source, fetched_at)
    VALUES (?, ?, ?, NOW())
    ON DUPLICATE KEY UPDATE content = VALUES(content), source = VALUES(source), fetched_at = NOW()
  `, [id, text, source]);

  return { text, source, cached: false };
}

function splitForTranslation(rawText) {
  const parts = [];
  const paras = String(rawText).split(/\n+/).filter(s => s.trim());
  paras.forEach(p => {
    let buf = '';
    const sentences = p.match(/[^.!?。！？]+[.!?。！？]?/g) || [p];
    for (const s of sentences) {
      const piece = s.trim();
      if (!piece) continue;
      if ((buf + ' ' + piece).trim().length <= MAX_SEGMENT_CHARS) {
        buf = (buf ? buf + ' ' : '') + piece;
      } else {
        if (buf) parts.push(buf.trim());
        if (piece.length <= MAX_SEGMENT_CHARS) {
          buf = piece;
        } else {
          for (let i = 0; i < piece.length; i += MAX_SEGMENT_CHARS) {
            parts.push(piece.slice(i, i + MAX_SEGMENT_CHARS));
          }
          buf = '';
        }
      }
    }
    if (buf) parts.push(buf.trim());
  });
  return parts.filter(Boolean);
}

function mapLang(lang) {
  const s = String(lang || '');
  if (/日文|日语|^ja\b/i.test(s)) return 'ja|zh-CN';
  if (/法文|法语|^fr\b/i.test(s)) return 'fr|zh-CN';
  if (/德文|德语|^de\b/i.test(s)) return 'de|zh-CN';
  if (/韩文|韩语|^ko\b/i.test(s)) return 'ko|zh-CN';
  return 'en|zh-CN';
}

async function translateMyMemory(text, langpair) {
  const url = new URL('https://api.mymemory.translated.net/get');
  url.searchParams.set('q', text);
  url.searchParams.set('langpair', langpair);
  if (MM_EMAIL) url.searchParams.set('de', MM_EMAIL);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error('翻译服务 HTTP ' + res.status);
    const data = await res.json();
    if (data.responseStatus !== 200) throw new Error(data.responseDetails || '翻译服务返回错误');
    const out = decodeHtmlEntities(String((data.responseData && data.responseData.translatedText) || ''));
    if (!out) throw new Error('翻译结果为空');
    return out;
  } finally {
    clearTimeout(timer);
  }
}

/* ---- 文本资源 gzip：data.json 从 7.8MB 压到约 1.5MB，公网带宽友好 ---- */
const COMPRESSIBLE = new Set(['.json', '.js', '.css', '.md', '.txt', '.svg', '.html']);
const gzipCache = new Map();

function acceptsGzip(req) {
  return /\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''));
}

function sendMaybeGzip(req, res, buf, contentType, cacheControl) {
  const useGzip = acceptsGzip(req) && buf.length > 1400;
  if (!useGzip) {
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': buf.length,
      'Cache-Control': cacheControl,
      'X-Content-Type-Options': 'nosniff'
    });
    if (req.method === 'HEAD') return res.end();
    return res.end(buf);
  }
  const body = zlib.gzipSync(buf, { level: 6 });
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Encoding': 'gzip',
    'Content-Length': body.length,
    'Vary': 'Accept-Encoding',
    'Cache-Control': cacheControl,
    'X-Content-Type-Options': 'nosniff'
  });
  if (req.method === 'HEAD') return res.end();
  return res.end(body);
}

async function serveStatic(req, res, rel) {
  if (!isPublicFile(rel)) return text(res, 404, 'Not found');
  const filePath = path.join(ROOT, rel);
  if (!filePath.startsWith(ROOT + path.sep)) return text(res, 404, 'Not found');
  const stat = await fs.stat(filePath).catch(() => null);
  if (!stat || !stat.isFile()) {
    const m = /^issues\/issue-(\d+)\.md$/.exec(rel);
    if (m) {
      const bundle = await loadIssuesBundle();
      const md = bundle[m[1]];
      if (md) return sendMaybeGzip(req, res, Buffer.from(md, 'utf8'), 'text/markdown; charset=utf-8', 'no-store');
    }
    return text(res, 404, 'Not found');
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME[ext] || 'application/octet-stream';
  const cacheControl = rel === 'index.html' ? 'no-cache' : 'no-store';

  if (!COMPRESSIBLE.has(ext)) {
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': stat.size,
      'Cache-Control': cacheControl,
      'X-Content-Type-Options': 'nosniff'
    });
    if (req.method === 'HEAD') return res.end();
    return res.end(await fs.readFile(filePath));
  }

  let buf = gzipCache.get(rel);
  if (!buf || buf.mtimeMs !== stat.mtimeMs || buf.size !== stat.size) {
    buf = { mtimeMs: stat.mtimeMs, size: stat.size, data: await fs.readFile(filePath) };
    gzipCache.set(rel, buf);
  }
  return sendMaybeGzip(req, res, buf.data, contentType, cacheControl);
}

async function handleApi(req, res, url) {
  const p = url.pathname;

  if (p === '/api/auth/status' && req.method === 'GET') {
    const session = await getSession(req);
    return json(res, 200, { authenticated: !!session, username: session ? session.username : null });
  }

  if (p === '/api/auth/login' && req.method === 'POST') {
    let body;
    try { body = await readJson(req); } catch (_) { return json(res, 400, { error: '请求格式错误' }); }
    const password = String(body.password || '');
    if (!password) return json(res, 400, { error: '请输入访问密码' });

    const [rows] = await pool.execute(
      'SELECT username FROM site_auth WHERE username = ? AND password_md5 = MD5(?) AND active = 1 LIMIT 1',
      [SITE_USERNAME, password]
    );
    if (!rows.length) {
      await new Promise(r => setTimeout(r, 250));
      return json(res, 401, { error: '密码错误，请重试' });
    }

    const token = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000);
    await pool.execute(
      'INSERT INTO auth_sessions (token, username, expires_at) VALUES (?, ?, ?)',
      [token, SITE_USERNAME, expiresAt]
    );
    res.setHeader('Set-Cookie', buildCookie(token, SESSION_TTL_SECONDS, requestIsSecure(req)));
    return json(res, 200, { ok: true });
  }

  if (p === '/api/auth/logout' && req.method === 'POST') {
    const token = parseCookies(req)[COOKIE_NAME];
    if (token) await pool.execute('DELETE FROM auth_sessions WHERE token = ?', [token]);
    res.setHeader('Set-Cookie', buildCookie('', 0, requestIsSecure(req)));
    return json(res, 200, { ok: true });
  }

  if (!(await requireAuth(req, res))) return;

  if (p === '/api/article' && req.method === 'GET') {
    const id = String(url.searchParams.get('id') || '');
    const entry = dataMap.get(id);
    if (!entry) return json(res, 404, { error: '未找到该条目' });
    const loaded = await loadArticleText(entry);
    if (!loaded.text) return json(res, 404, { error: '暂无法获取原文全文' });
    return json(res, 200, {
      id,
      title: entry.title,
      url: entry.url,
      lang: entry.lang,
      source: loaded.source,
      cached: loaded.cached,
      original: splitForTranslation(loaded.text)
    });
  }

  if (p === '/api/translate' && req.method === 'POST') {
    let body;
    try { body = await readJson(req); } catch (_) { return json(res, 400, { error: '请求格式错误' }); }
    const sourceText = String(body.text || '').trim();
    if (!sourceText) return json(res, 400, { error: '缺少待翻译文本' });
    if (sourceText.length > MAX_SEGMENT_CHARS + 60) return json(res, 400, { error: '单段文本过长' });

    const langpair = mapLang(body.lang);
    const cacheKey = crypto.createHash('md5').update(langpair + '\n' + sourceText).digest('hex');
    const [cached] = await pool.execute(
      'SELECT translated_text FROM translation_cache WHERE cache_key = ? LIMIT 1',
      [cacheKey]
    );
    if (cached.length && cached[0].translated_text) {
      return json(res, 200, { text: cached[0].translated_text, cached: true });
    }

    let translated;
    try {
      translated = await translateMyMemory(sourceText, langpair);
    } catch (err) {
      return json(res, 502, { error: '翻译服务暂时不可用：' + err.message });
    }
    await pool.execute(`
      INSERT IGNORE INTO translation_cache (cache_key, langpair, source_text, translated_text)
      VALUES (?, ?, ?, ?)
    `, [cacheKey, langpair, sourceText, translated]);
    return json(res, 200, { text: translated, cached: false });
  }

  return json(res, 404, { error: '接口不存在' });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    const rel = safeRel(url.pathname);
    if (!rel) return text(res, 400, 'Bad request');
    if (isProtectedFile(rel) && !(await getSession(req))) return json(res, 401, { error: '未登录或登录已过期' });
    return await serveStatic(req, res, rel);
  } catch (err) {
    console.error('请求处理失败：', err);
    if (!res.headersSent) return json(res, 500, { error: '服务器内部错误' });
    res.end();
  }
});

server.on('clientError', (err, socket) => {
  if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
});

(async () => {
  try {
    await initDb();
    await loadDataMap();
    server.listen(PORT, '0.0.0.0', () => {
      console.log(`周刊导航后端已启动：0.0.0.0:${PORT}`);
    });
  } catch (err) {
    console.error('启动失败：', err);
    process.exit(1);
  }
})();
