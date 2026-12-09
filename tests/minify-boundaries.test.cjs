'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');

const script = path.resolve(__dirname, '../tools/minify-web.mjs');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flynn-压缩边界-'));
  const www = path.join(root, 'app/assets/www');
  const build = path.join(root, 'app/build');
  fs.mkdirSync(path.join(www, 'soundlab/sounds/gt-r'), { recursive: true });
  fs.writeFileSync(path.join(root, 'app/sound-distribution.json'), JSON.stringify({
    variant: 'desktop', profileCount: 1, recordingIds: [], soundDirectories: ['gt-r']
  }));
  fs.writeFileSync(path.join(www, 'soundlab/profiles.json'), JSON.stringify({
    profiles: [{ id: '原有车型', recording: { layers: [{ file: '/sounds/gt-r/原有录音.opus' }] } }]
  }));
  fs.writeFileSync(path.join(www, 'soundlab/sounds/gt-r/原有录音.opus'), '原有录音');
  fs.writeFileSync(path.join(www, 'index.html'), '<script src="entry.js"></script>');
  fs.writeFileSync(path.join(www, 'entry.js'), 'console.log("构建资源");');
  fs.cpSync(path.resolve(__dirname, '../app/assets/www/sr/official'),
    path.join(www, 'sr/official'), { recursive: true });
  t.after(() => {
    assert.equal(path.dirname(root).toLowerCase(), path.resolve(os.tmpdir()).toLowerCase());
    assert.ok(path.basename(root).startsWith('flynn-压缩边界-'));
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { root, www, build };
}

function minify(www, out) {
  return spawnSync(process.execPath, [script, www, out], {
    encoding: 'utf8', timeout: 30000, windowsHide: true
  });
}

test('压缩CLI只替换独立build输出，重复构建清除旧缓存并保留源资源', t => {
  const f = fixture(t), out = path.join(f.build, 'min-assets/www');
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, '旧资源.js'), '旧缓存');
  const result = minify(f.www, out);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(fs.existsSync(path.join(out, '旧资源.js')), false);
  assert.ok(fs.readFileSync(path.join(out, 'entry.js'), 'utf8').includes('构建资源'));
  assert.equal(fs.readFileSync(path.join(f.www, 'entry.js'), 'utf8'), 'console.log("构建资源");');
  assert.equal(fs.readFileSync(path.join(out, 'soundlab/sounds/gt-r/原有录音.opus'), 'utf8'), '原有录音');
});

test('build内父目录联接不能把压缩清理和复制引向外部目录', t => {
  const f = fixture(t), protectedRoot = path.join(f.root, '受保护目录');
  const protectedWww = path.join(protectedRoot, 'www');
  fs.mkdirSync(protectedWww, { recursive: true });
  fs.mkdirSync(f.build, { recursive: true });
  const marker = path.join(protectedWww, '保留文件.txt');
  fs.writeFileSync(marker, '必须保留');
  const link = path.join(f.build, '链接');
  fs.symlinkSync(protectedRoot, link, process.platform === 'win32' ? 'junction' : 'dir');
  const result = minify(f.www, path.join(link, 'www'));
  assert.notEqual(result.status, 0, '压缩CLI必须在清理前拒绝联接输出');
  assert.match(result.stdout + result.stderr, /链接|联接/);
  assert.equal(fs.readFileSync(marker, 'utf8'), '必须保留');
  assert.equal(fs.existsSync(path.join(protectedWww, 'entry.js')), false);
});

test('源目录内的文件符号链接不能将目录外资源复制进压缩产物', t => {
  const f = fixture(t), external = path.join(f.root, '目录外脚本.js');
  fs.writeFileSync(external, 'console.log("目录外资源");');
  const entry = path.join(f.www, 'entry.js');
  fs.unlinkSync(entry);
  try { fs.symlinkSync(external, entry, 'file'); }
  catch (error) {
    if (error.code === 'EPERM') { t.skip('当前主机未授予文件符号链接权限'); return; }
    throw error;
  }
  const result = minify(f.www, path.join(f.build, 'min-assets/www'));
  assert.notEqual(result.status, 0, '压缩CLI必须拒绝目录外文件链接');
  assert.match(result.stdout + result.stderr, /链接|联接/);
  assert.equal(fs.readFileSync(external, 'utf8'), 'console.log("目录外资源");');
});
