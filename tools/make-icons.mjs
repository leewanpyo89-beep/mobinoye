// PWA 아이콘 만들기: SVG를 임시 폴더에 쓰고 Edge 헤드리스로 PNG를 찍는다.
// 결과: web/public/icons/icon-192.png, icon-512.png, maskable-512.png
// 실행: node tools/make-icons.mjs   (Windows, Microsoft Edge 필요)
// 디자인(docs/UI.md 7장): 어두운 배경 #0B0C0E 둥근 사각형, 초록 #34D399 체크 표시와 흰 글자 '모'.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inflateSync } from 'node:zlib';

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'web', 'public', 'icons');

const BG = '#0B0C0E';
const GREEN = '#34D399';

/** 가운데 내용: 흰 '모' + 초록 체크(어두운 테두리로 글자와 띄움). 512 좌표계 */
const CONTENT = `
  <g transform="translate(-30 -6)">
    <text x="214" y="326" text-anchor="middle" font-family="'Malgun Gothic','맑은 고딕',sans-serif"
          font-weight="700" font-size="276" fill="#FFFFFF">모</text>
    <polyline points="300,334 356,390 456,272" fill="none" stroke="${BG}" stroke-width="88"
              stroke-linecap="round" stroke-linejoin="round"/>
    <polyline points="300,334 356,390 456,272" fill="none" stroke="${GREEN}" stroke-width="48"
              stroke-linecap="round" stroke-linejoin="round"/>
  </g>`;

/** 일반 아이콘: 둥근 사각형(모서리 투명) */
function svgAny(size) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 512 512">
  <rect x="0" y="0" width="512" height="512" rx="112" fill="${BG}"/>
  <rect x="5" y="5" width="502" height="502" rx="107" fill="none" stroke="#2A2D35" stroke-width="10"/>
  <g transform="translate(256 256) scale(0.94) translate(-256 -256)">${CONTENT}</g>
</svg>`;
}

/** 마스커블 아이콘: 꽉 찬 배경, 내용은 가운데 안전 영역(지름 80%) 안 */
function svgMaskable(size) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 512 512">
  <rect x="0" y="0" width="512" height="512" fill="${BG}"/>
  <g transform="translate(256 256) scale(0.72) translate(-256 -256)">${CONTENT}</g>
</svg>`;
}

/** PNG 머리에서 크기·색 형식, 첫 픽셀 알파를 읽는다 (첫 줄 첫 픽셀은 필터와 상관없이 원래 값) */
function inspectPng(file) {
  const buf = readFileSync(file);
  if (buf.readUInt32BE(12) !== 0x49484452) throw new Error('PNG 형식이 아니에요: ' + file);
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  const colorType = buf[25];
  let alpha = 255;
  if (colorType === 6) {
    const chunks = [];
    for (let p = 8; p < buf.length; ) {
      const len = buf.readUInt32BE(p);
      const type = buf.toString('ascii', p + 4, p + 8);
      if (type === 'IDAT') chunks.push(buf.subarray(p + 8, p + 8 + len));
      p += 12 + len;
    }
    const raw = inflateSync(Buffer.concat(chunks));
    alpha = raw[4];
  }
  return { width, height, colorType, alpha };
}

function render(svg, size, outFile, work) {
  const svgFile = join(work, `icon-${size}-${Math.random().toString(36).slice(2)}.svg`);
  writeFileSync(svgFile, svg, 'utf8');
  const profile = mkdtempSync(join(work, 'edge-profile-'));
  execFileSync(
    EDGE,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-sync',
      '--hide-scrollbars',
      '--force-device-scale-factor=1',
      '--default-background-color=00000000',
      `--user-data-dir=${profile}`,
      `--window-size=${size},${size}`,
      `--screenshot=${outFile}`,
      pathToFileURL(svgFile).href,
    ],
    { stdio: 'ignore', timeout: 60_000 },
  );
  if (!existsSync(outFile)) throw new Error('Edge가 PNG를 만들지 못했어요: ' + outFile);
  const info = inspectPng(outFile);
  if (info.width !== size || info.height !== size) {
    throw new Error(`크기가 달라요: ${outFile} ${info.width}x${info.height} (기대 ${size}x${size})`);
  }
  return info;
}

if (!existsSync(EDGE)) {
  console.error('Microsoft Edge를 찾지 못했어요: ' + EDGE);
  process.exit(1);
}

mkdirSync(outDir, { recursive: true });
const work = mkdtempSync(join(tmpdir(), 'mobinoye-icons-'));
try {
  const jobs = [
    ['icon-192.png', 192, svgAny(192), true],
    ['icon-512.png', 512, svgAny(512), true],
    ['maskable-512.png', 512, svgMaskable(512), false],
  ];
  for (const [name, size, svg, roundCorner] of jobs) {
    const info = render(svg, size, join(outDir, name), work);
    const corner = roundCorner ? (info.alpha === 0 ? ', 모서리 투명' : ', 모서리 투명 아님(배경색으로 채워짐)') : '';
    console.log(`만듦: web/public/icons/${name} (${info.width}x${info.height}${corner})`);
  }
} finally {
  // 이 스크립트가 만든 임시 폴더만 지운다 (Edge가 늦게 놓아주면 몇 번 다시 시도)
  try {
    rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  } catch {
    console.warn('임시 폴더를 다 지우지 못했어요(나중에 OS가 정리해요): ' + work);
  }
}
