'use strict';

const { randomBytes } = require('node:crypto');
const { chmodSync, chownSync, linkSync, readFileSync, unlinkSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

function read(file) {
  try { return readFileSync(file, 'utf8'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

function readSettings(file, name) {
  const text = read(file);
  if (text === undefined) return;
  try {
    const settings = JSON.parse(text);
    if (!settings || Array.isArray(settings) || typeof settings !== 'object') throw new Error();
    return settings;
  } catch { throw new Error('Cannot read ' + name + '; nothing was changed.'); }
}

function checkPassword(password) {
  if (typeof password !== 'string' || !password || password !== password.trim() || /[\r\n\x00]/.test(password)) {
    throw new Error('PostgreSQL password must be nonempty and must not contain newlines, NULs, or surrounding whitespace.');
  }
}

function prepare({ passwordDir, previous, supplied, owner = () => {} }) {
  const file = join(passwordDir, 'password');
  const present = read(file);
  const legacy = readSettings(join(previous, 'n8n-credentials/secrets.json'), 'the legacy credentials file');
  const legacyPassword = legacy?.['postgres-password'];
  const legacyKey = legacy?.['n8n-key'];
  const initialized = read(join(previous, 'n8n-postgres/PG_VERSION')) !== undefined;

  if (legacy && (typeof legacyKey !== 'string' || !legacyKey || !legacyPassword)) {
    throw new Error('Legacy credentials are incomplete; restore them before redeploying.');
  }
  for (const value of [present, legacyPassword, supplied]) {
    if (value !== undefined) checkPassword(value);
  }
  if (new Set([present, legacyPassword, supplied].filter(value => value !== undefined)).size > 1) {
    throw new Error('The supplied PostgreSQL password does not match the stored password. No password was changed.');
  }
  if (initialized) {
    const key = readSettings(join(previous, 'n8n-state/config'), 'the n8n settings file')?.encryptionKey;
    if (typeof key !== 'string' || !key || (legacyKey !== undefined && key !== legacyKey)) {
      throw new Error('Cannot verify the existing n8n encryption key. Keep the old deployment and restore its n8n-state volume before redeploying.');
    }
    if (present === undefined && legacyPassword === undefined && supplied === undefined) {
      throw new Error('PostgreSQL already contains data. Provide its current POSTGRES_PASSWORD; no new password was generated.');
    }
  }

  if (present !== undefined) {
    owner(file);
    return 'Existing PostgreSQL password is ready.';
  }
  const password = legacyPassword ?? supplied ?? randomBytes(32).toString('hex');
  const staged = join(passwordDir, '.password-' + randomBytes(8).toString('hex'));
  writeFileSync(staged, password, { mode: 0o400, flag: 'wx' });
  try {
    owner(staged);
    linkSync(staged, file);
  } catch (error) {
    if (error.code !== 'EEXIST' || read(file) !== password) throw error;
  } finally { unlinkSync(staged); }
  return legacyPassword !== undefined ? 'Reused the existing PostgreSQL password.' : 'PostgreSQL password is ready.';
}

module.exports = { prepare };
if (process.argv[1] === 'prepare-postgres-volume') {
  try {
    console.log(prepare({ passwordDir: '/password-volume', previous: '/previous',
      supplied: process.env.POSTGRES_PASSWORD, owner(file) { chownSync(file, 1000, 1000); chmodSync(file, 0o400); },
    }));
  } catch (error) {
    console.error(error.code ? 'Could not prepare the PostgreSQL password volume (' + error.code + ').' : error.message);
    process.exitCode = 1;
  }
}
