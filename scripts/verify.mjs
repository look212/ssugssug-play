// 커밋 전 자가 검증: 시크릿, 위험 패턴, 외부 도메인, JS 문법, 파일 크기
import { readFileSync, readdirSync, statSync } from "node:fs";
import { Script } from "node:vm";

const ALLOWED_DOMAINS = ["fonts.googleapis.com", "fonts.gstatic.com", "look212.github.io", "github.com",
  "ssugssug-feed.jobong212.workers.dev", "map.naver.com", "ssugssug.noriquiz.com"];
const SECRET_PATTERNS = [
  /sk-[A-Za-z0-9]{20,}/, /ghp_[A-Za-z0-9]{20,}/, /github_pat_[A-Za-z0-9_]{20,}/,
  /AKIA[0-9A-Z]{16}/, /-----BEGIN (RSA |EC )?PRIVATE KEY-----/,
  /(api[_-]?key|secret|token|password)\s*[:=]\s*["'][^"']{8,}["']/i,
];
const DANGER_PATTERNS = [/\beval\s*\(/, /new Function\s*\(/, /document\.write\s*\(/];
let fail = 0;
const files = [];
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    if (name === ".git" || name === "node_modules") continue;
    const path = dir + "/" + name;
    if (statSync(path).isDirectory()) walk(path); else files.push(path);
  }
})(".");

for (const f of files) {
  const size = statSync(f).size;
  if (size > 2_000_000) { console.error("FAIL oversized:", f, size); fail++; }
  if (/\.(exe|dll|so|dylib|bin|sh|bat)$/.test(f)) { console.error("FAIL executable:", f); fail++; }
  if (!/\.(html|js|mjs|md|json|webmanifest|yml|yaml|txt)$/.test(f)) continue;
  const text = readFileSync(f, "utf8");
  text.split("\n").forEach((line, i) => {
    for (const p of SECRET_PATTERNS)
      if (p.test(line)) { console.error(`FAIL secret-pattern ${f}:${i + 1}`); fail++; }
    for (const p of DANGER_PATTERNS)
      if (p.test(line)) { console.error(`FAIL danger-pattern ${f}:${i + 1}`); fail++; }
    for (const m of line.matchAll(/https?:\/\/([a-z0-9.-]+)/gi))
      if (!ALLOWED_DOMAINS.includes(m[1])) { console.error(`FAIL external-domain ${f}:${i + 1} ${m[1]}`); fail++; }
  });
}
// 인라인 JS 문법 검사
const html = readFileSync("index.html", "utf8");
const js = html.match(/<script>([\s\S]*)<\/script>/)[1];
new Script(js); // 문법 검사만, 실행하지 않음
new Script(readFileSync("sw.js", "utf8"));
// Worker는 ES 모듈이라 export default를 대입으로 바꿔 문법만 검사
new Script(readFileSync("worker/feed-worker.js", "utf8").replace("export default", "const __worker ="));
JSON.parse(readFileSync("manifest.webmanifest", "utf8"));
console.log(fail ? `VERIFY FAILED (${fail})` : "VERIFY OK");
process.exit(fail ? 1 : 0);
