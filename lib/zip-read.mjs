import { inflateRawSync } from 'node:zlib';

// 最小 ZIP 读取器：只依赖 Node 内置 zlib，避免系统 unzip 对中文/UTF-8 文件名的编码问题。
// 返回 Map<文件路径, Buffer>；仅支持 stored(0) 与 deflate(8)，并限制解压总量防止压缩炸弹。
export function readZip(buffer, { maxEntries = 6000, maxBytes = 800 * 1024 * 1024 } = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) throw new Error('压缩包为空或已损坏。');
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('不是有效的 ZIP 压缩包。');
  const total = buffer.readUInt16LE(eocd + 10);
  const cdSize = buffer.readUInt32LE(eocd + 12);
  const cdOffset = buffer.readUInt32LE(eocd + 16);
  if (total > maxEntries) throw new Error('压缩包内文件数量过多，请只导出当前需要的画板。');
  if (cdOffset + cdSize > buffer.length) throw new Error('压缩包目录已损坏。');
  const files = new Map();
  let offset = cdOffset;
  let written = 0;
  for (let index = 0; index < total; index++) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error('压缩包目录已损坏。');
    const flags = buffer.readUInt16LE(offset + 8);
    const method = buffer.readUInt16LE(offset + 10);
    const compSize = buffer.readUInt32LE(offset + 20);
    const uncompSize = buffer.readUInt32LE(offset + 24);
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    if ((flags & 1) !== 0) throw new Error('不支持加密的压缩包。');
    const rawName = buffer.subarray(offset + 46, offset + 46 + nameLen);
    const name = rawName.toString('utf8').replace(/\\/g, '/');
    offset += 46 + nameLen + extraLen + commentLen;
    if (!name || name.endsWith('/') || name.startsWith('__MACOSX/') || /(^|\/)\._/.test(name)) continue;
    if (name.includes('\0') || name.split('/').includes('..')) throw new Error('压缩包内包含不安全的路径。');
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) throw new Error('压缩包文件头已损坏。');
    const lName = buffer.readUInt16LE(localOffset + 26);
    const lExtra = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lName + lExtra;
    if (dataStart + compSize > buffer.length) throw new Error('压缩包数据不完整。');
    if (uncompSize > 80 * 1024 * 1024) throw new Error('压缩包内单个文件过大。');
    written += uncompSize;
    if (written > maxBytes) throw new Error('压缩包解压后体积过大。');
    const data = buffer.subarray(dataStart, dataStart + compSize);
    let content;
    if (method === 0) content = Buffer.from(data);
    else if (method === 8) {
      content = inflateRawSync(data, { maxOutputLength: Math.max(1, uncompSize) + 1024 });
    } else throw new Error('压缩包使用了不支持的压缩方式。');
    files.set(name, content);
  }
  return files;
}
