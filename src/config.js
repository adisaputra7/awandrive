'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function parseDotEnv(envPath) {
  if (!fs.existsSync(envPath)) return {};
  const out = {};
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

function loadConfig(overrides = {}) {
  const fileEnv = parseDotEnv(path.resolve(process.cwd(), '.env'));
  const get = (k, def) => {
    if (overrides[k] !== undefined) return overrides[k];
    if (process.env[k] !== undefined && process.env[k] !== '') return process.env[k];
    if (fileEnv[k] !== undefined && fileEnv[k] !== '') return fileEnv[k];
    return def;
  };

  const dataDir = path.resolve(process.cwd(), String(get('DATA_DIR', './data')));
  const uploadsDir = path.join(dataDir, 'uploads');
  fs.mkdirSync(uploadsDir, { recursive: true });

  let jwtSecret = String(get('JWT_SECRET', ''));
  if (!jwtSecret) {
    const secretFile = path.join(dataDir, '.jwt_secret');
    if (fs.existsSync(secretFile)) {
      jwtSecret = fs.readFileSync(secretFile, 'utf8').trim();
    } else {
      jwtSecret = crypto.randomBytes(48).toString('hex');
      fs.writeFileSync(secretFile, jwtSecret, { mode: 0o600 });
    }
  }

  const defaultQuotaMB = Math.max(10, Number(get('DEFAULT_QUOTA_MB', 5120)) || 5120);
  const maxUploadMB = Math.max(1, Number(get('MAX_UPLOAD_MB', 1024)) || 1024);
  const allowRegRaw = String(get('ALLOW_REGISTRATION', 'true')).toLowerCase();

  return {
    port: Number(get('PORT', 3000)) || 3000,
    host: String(get('HOST', '0.0.0.0')),
    dataDir,
    uploadsDir,
    dbFile: path.join(dataDir, 'db.json'),
    jwtSecret,
    defaultQuotaBytes: defaultQuotaMB * 1024 * 1024,
    maxUploadBytes: maxUploadMB * 1024 * 1024,
    maxUploadMB,
    allowRegistration: allowRegRaw !== 'false' && allowRegRaw !== '0'
  };
}

module.exports = { loadConfig };
