// 用 adb exec-out 直接拿二进制截图（PowerShell 重定向会写成 UTF-16，adb pull 对中文路径不友好）
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const adb = process.env.ADB || 'C:\\Users\\guoxi\\Desktop\\ESP32\\tools\\platform-tools\\adb.exe';
const out = process.argv[2] || 'C:\\Users\\guoxi\\Desktop\\远程控制\\verify\\tablet-now.png';
const buf = await new Promise((res, rej) => {
  const p = spawn(adb, ['exec-out', 'screencap', '-p'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const chunks = [];
  p.stdout.on('data', c => chunks.push(c));
  p.on('error', rej);
  p.on('close', code => code === 0 ? res(Buffer.concat(chunks)) : rej(new Error('adb exit ' + code)));
});
writeFileSync(out, buf);
console.log('wrote', out, buf.length);