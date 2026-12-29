'use strict';

const assert = require('node:assert/strict');
const { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { prepare } = require('../scripts/prepare-postgres.cjs');

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'n8n-password-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const previous = join(dir, 'previous');
  const passwordDir = join(dir, 'password');
  mkdirSync(passwordDir);
  for (const volume of ['n8n-state', 'n8n-postgres', 'n8n-credentials']) {
    mkdirSync(join(previous, volume), { recursive: true });
  }
  const file = join(passwordDir, 'password');
  return { previous, passwordDir, file };
}

test('uses supplied env for a fresh install without writing an n8n key or changing the password on a repeat', t => {
  const dirs = fixture(t);
  prepare({ ...dirs, supplied: 'example supplied password' });
  assert.equal(readFileSync(dirs.file, 'utf8'), 'example supplied password');
  assert.equal(statSync(dirs.file).mode & 0o777, 0o400);
  assert.match(prepare(dirs), /Existing/);
  assert.throws(() => prepare({ ...dirs, supplied: 'replacement' }), /does not match/);
  assert.equal(readFileSync(dirs.file, 'utf8'), 'example supplied password');
  assert.equal(existsSync(join(dirs.previous, 'n8n-state/config')), false);
});

test('generates a password once on a fresh install when none is supplied', t => {
  const dirs = fixture(t);
  prepare(dirs);
  const first = readFileSync(dirs.file, 'utf8');
  assert.match(first, /^[0-9a-f]{64}$/);
  prepare(dirs);
  assert.equal(readFileSync(dirs.file, 'utf8'), first);
});

test('migrates the old PostgreSQL password without rewriting or rotating n8n credentials', t => {
  const dirs = fixture(t);
  const config = join(dirs.previous, 'n8n-state/config');
  const legacy = join(dirs.previous, 'n8n-credentials/secrets.json');
  const n8n = JSON.stringify({ encryptionKey: 'original-key', other: 'retained' });
  const keys = JSON.stringify({ 'postgres-password': 'original-password', 'n8n-key': 'original-key' });
  writeFileSync(join(dirs.previous, 'n8n-postgres/PG_VERSION'), '17\n');
  writeFileSync(config, n8n);
  writeFileSync(legacy, keys);
  assert.throws(() => prepare({ ...dirs, supplied: 'wrong' }), /does not match/);
  assert.equal(existsSync(dirs.file), false);
  assert.match(prepare(dirs), /Reused/);
  assert.equal(readFileSync(dirs.file, 'utf8'), 'original-password');
  assert.equal(readFileSync(config, 'utf8'), n8n);
  assert.equal(readFileSync(legacy, 'utf8'), keys);
});

test('refuses to mint a password for an existing database or continue without its existing key', t => {
  const dirs = fixture(t);
  const config = join(dirs.previous, 'n8n-state/config');
  writeFileSync(join(dirs.previous, 'n8n-postgres/PG_VERSION'), '17\n');
  assert.throws(() => prepare(dirs), /Cannot verify the existing n8n encryption key/);
  writeFileSync(config, JSON.stringify({ encryptionKey: 'existing-key' }));
  assert.throws(() => prepare(dirs), /PostgreSQL already contains data/);
  writeFileSync(join(dirs.previous, 'n8n-credentials/secrets.json'), JSON.stringify({
    'postgres-password': 'existing-password', 'n8n-key': 'different-key',
  }));
  assert.throws(() => prepare(dirs), /Cannot verify the existing n8n encryption key/);
  assert.equal(existsSync(dirs.file), false);
});
