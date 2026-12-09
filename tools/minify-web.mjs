// 把 app/assets/www 压缩混淆后输出到 build/www-min，供 Gradle mergeAssets 使用。
// 用法: node tools/minify-web.mjs <srcDir> <outDir>
import { minify } from 'terser';
import fs from 'node:fs';
import path from 'node:path';
import { verifySoundDistribution } from './verify-sound-distribution.mjs';
import { verifyOfficialResources } from './verify-sr-official.mjs';

const [src, out] = process.argv.slice(2);
if (!src || !out) {
  console.error('用法：node tools/minify-web.mjs <资源目录> <输出目录>');
  process.exit(1);
}

const distribution = verifySoundDistribution(src);
console.log(`音源隔离检查通过：${distribution.variant === 'desktop' ? '主仓' : '声浪仓'}，${distribution.profiles} 个车型，${distribution.recordings} 组专属录音`);
const official = verifyOfficialResources(src);
console.log(`官方 SR 来源检查通过：${official.files} 个原始资源，${official.actors} 类参与者`);
const buildRoot = path.resolve(src, '../../build');
if (!path.resolve(out).startsWith(buildRoot + path.sep)) {
  throw new Error('压缩输出目录必须位于当前应用的 build 目录内');
}
// 前缀校验不能识别父目录联接；清理前逐级检查，禁止把删除和写入带到目录边界之外。
for (const target of [src, out]) {
  for (let current = path.resolve(target);;) {
    if (fs.lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error('压缩资源路径包含链接或联接点，已拒绝清理和复制');
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
}
fs.rmSync(out, { recursive: true, force: true });

let jsIn = 0, jsOut = 0, files = 0;

async function walk(dir, rel) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, ent.name);
    const r = rel ? rel + '/' + ent.name : ent.name;
    if (ent.isSymbolicLink()) throw new Error('压缩资源树包含链接或联接点：' + r);
    if (ent.isDirectory()) {
      if (r === 'soundlab/sounds/embedded') continue;
      await walk(abs, r);
      continue;
    }
    if (ent.name.endsWith('.md') || r === 'soundlab/audio-manifest.json' || r === 'soundlab/embedded-manifest.json') continue;
    const dest = path.join(out, r);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    files++;
    if (ent.name.endsWith('.js')) {
      const code = fs.readFileSync(abs, 'utf8');
      const res = await minify(code, {
        compress: { passes: 2 },
        mangle: true,
        format: { comments: false },
      });
      if (res.error) throw res.error;
      jsIn += code.length; jsOut += res.code.length;
      fs.writeFileSync(dest, res.code);
    } else if (ent.name.endsWith('.css')) {
      const code = fs.readFileSync(abs, 'utf8');
      const min = code
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .split('\n').map(l => l.trim()).filter(Boolean).join('\n');
      fs.writeFileSync(dest, min);
    } else if (ent.name.endsWith('.html')) {
      const code = fs.readFileSync(abs, 'utf8');
      fs.writeFileSync(dest, code.replace(/<!--[\s\S]*?-->/g, ''));
    } else {
      fs.copyFileSync(abs, dest);
    }
  }
}

await walk(src, '');
console.log(`前端资源压缩完成：${files} 个文件，JS ${(jsIn / 1024).toFixed(0)}KB → ${(jsOut / 1024).toFixed(0)}KB`);
