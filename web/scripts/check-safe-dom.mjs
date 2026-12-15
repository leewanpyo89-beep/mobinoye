// 안전 DOM 검사: 서버·게임·Claude 글을 HTML로 넣는 코드를 막는다 (docs/UI.md 0장)
// web/src와 index.html에서 금지 패턴을 찾으면 줄 번호와 함께 보여주고 실패(exit 1)한다.
// 실행: node scripts/check-safe-dom.mjs  (npm run build 앞에서 자동 실행)
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const webDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const targets = [join(webDir, 'src'), join(webDir, 'index.html')];
const EXT = /\.(ts|tsx|js|jsx|mjs|cjs|html)$/i;

const RULES = [
  ['dangerouslySetInnerHTML', /dangerouslySetInnerHTML/],
  ['innerHTML', /innerHTML/],
  ['outerHTML', /outerHTML/],
  ['insertAdjacentHTML', /insertAdjacentHTML/],
  ['document.write', /document\s*\.\s*write/],
  ['new Function', /new\s+Function\b/],
  ['eval(', /\beval\s*\(/],
  // HTML 문자열을 DOM으로 바꾸는 그 밖의 길 (같은 github.io 주소를 내비서와 함께 쓰므로 함께 막는다)
  ['setHTMLUnsafe', /setHTMLUnsafe|parseHTMLUnsafe/],
  ['createContextualFragment', /createContextualFragment/],
  ['srcdoc', /srcdoc/i],
  ['DOMParser', /DOMParser/],
  ['javascript: URL', /javascript:/i],
];

function walk(p, out) {
  const st = statSync(p, { throwIfNoEntry: false });
  if (!st) return out;
  if (st.isDirectory()) {
    for (const name of readdirSync(p)) walk(join(p, name), out);
  } else if (EXT.test(p)) {
    out.push(p);
  }
  return out;
}

const files = targets.flatMap((t) => walk(t, []));
const hits = [];
for (const file of files) {
  const lines = readFileSync(file, 'utf8').split(/\r?\n/);
  lines.forEach((line, i) => {
    for (const [name, re] of RULES) {
      if (re.test(line)) hits.push(`${relative(webDir, file).replace(/\\/g, '/')}:${i + 1}  [${name}]  ${line.trim().slice(0, 120)}`);
    }
  });
}

if (hits.length) {
  console.error(`안전 DOM 검사 실패: 금지된 코드 ${hits.length}곳`);
  for (const h of hits) console.error('  ' + h);
  console.error('서버·게임·Claude 글은 React 텍스트로만 넣어 주세요.');
  process.exit(1);
}
console.log(`안전 DOM 검사 통과 (파일 ${files.length}개)`);
