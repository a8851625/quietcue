'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const yaml = require('js-yaml');
const zlib = require('node:zlib');
const { version, build } = require('../package.json');
const digest = (data, algorithm, encoding = 'hex') => crypto.createHash(algorithm).update(data).digest(encoding);
function releaseManifest({ directory, tag, notes, arch }) {
  if (!['arm64', 'x64'].includes(arch) || tag !== `v${version}` || !notes?.split(/\r?\n/).includes(`# ${tag}`) || /REPLACE|MANUAL_PENDING/.test(notes)) throw new Error('版本/tag/发布说明不一致或未完成；notes 首级标题须为 # v版本号');
  const names = [`QuietCue-mac-${arch}.dmg`, `QuietCue-mac-${arch}.zip`, `QuietCue-mac-${arch}.zip.blockmap`, 'latest-mac.yml'];
  const files = names.map(name => {
    const full = path.join(directory, name);
    if (!fs.lstatSync(full).isFile()) throw new Error('发布文件必须是普通文件');
    const data = fs.readFileSync(full); if (!data.length) throw new Error('发布文件为空');
    return { name, bytes: data.length, sha256: digest(data, 'sha256'), sha512: digest(data, 'sha512', 'base64') };
  });
  const metadata = yaml.load(fs.readFileSync(path.join(directory, 'latest-mac.yml'), 'utf8'), { schema: yaml.JSON_SCHEMA });
  if (metadata?.version !== version || !Array.isArray(metadata.files) || !metadata.files.length) throw new Error('更新元数据版本/files 不一致');
  const seen = new Set();
  for (const entry of metadata.files) {
    const file = files.find(f => f.name === entry.url);
    if (!file || !/\.(zip|dmg)$/.test(file.name) || seen.has(file.name) || entry.sha512 !== file.sha512 || entry.size !== file.bytes) throw new Error('更新文件/大小/SHA512 不一致');
    seen.add(file.name);
  }
  const zip = files.find(f => f.name.endsWith('.zip'));
  if (!seen.has(zip.name) || metadata.path !== zip.name || metadata.sha512 !== zip.sha512) throw new Error('ZIP 更新路径/SHA512 不一致');
  const blockmap = JSON.parse(zlib.inflateRawSync(fs.readFileSync(path.join(directory, zip.name + '.blockmap')), { maxOutputLength: 16 * 1024 * 1024 }));
  if (blockmap.version !== '2' || !Array.isArray(blockmap.files) || blockmap.files.length !== 1) throw new Error('blockmap 格式不一致');
  const blocks = blockmap.files[0];
  if (blocks.offset !== 0 || !Array.isArray(blocks.sizes) || !blocks.sizes.length || !Array.isArray(blocks.checksums) || blocks.checksums.length !== blocks.sizes.length || blocks.sizes.some(n => !Number.isSafeInteger(n) || n <= 0) || blocks.checksums.some(c => typeof c !== 'string' || !/^[A-Za-z0-9+/=]+$/.test(c)) || blocks.sizes.reduce((a, b) => a + b, 0) !== zip.bytes) throw new Error('blockmap 与 ZIP 字节覆盖不一致');
  return { schemaVersion: 1, repository: `${build.publish.owner}/${build.publish.repo}`, version, tag, arch,
    notesSha256: digest(notes, 'sha256'), files, signing: 'MANUAL_PENDING', notarization: 'MANUAL_PENDING', approval: 'MANUAL_PENDING',
    scope: 'local file/hash inventory and blockmap byte coverage; not codesign, block checksum verification or release approval' };
}
if (require.main === module) {
  try {
    const [directory, tag, notesPath, arch, output] = process.argv.slice(2);
    if (!output) throw new Error('Usage: node scripts/release-manifest.js DIR vVERSION NOTES.md arm64|x64 OUTPUT.json');
    const report = releaseManifest({ directory, tag, notes: fs.readFileSync(notesPath, 'utf8'), arch });
    fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
    console.log('PASS: 本地发布文件/哈希清单；签名、公证与正式发布 MANUAL_PENDING');
  } catch (error) {
    // YAML/JSON parser errors can echo source lines containing private URLs.
    console.error(error.name === 'YAMLException' || error instanceof SyntaxError ? '发布元数据/blockmap 格式错误；未发布' : error.code ? '发布输入缺失/无法读取；未发布' : error.message);
    process.exitCode = 1;
  }
}
module.exports = { releaseManifest };
