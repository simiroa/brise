// 폰 앱(셸) 릴리즈 APK 를 빌드해 본체 리소스 폴더로 복사하고 shell.json 을 만든다.
// 릴리즈 순서: npm run build:shell → npm run tauri build  (docs/PLAN-2026-12-03-mobile-install.md §4.3)
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, statSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const shell = join(root, "mobile-shell");
const outDir = join(root, "src-tauri", "resources", "shell");

// 버전은 build.gradle.kts 가 유일한 원천 — 여기서 파싱한다.
const gradleSrc = readFileSync(join(shell, "app", "build.gradle.kts"), "utf8");
const version_code = Number(/versionCode\s*=\s*(\d+)/.exec(gradleSrc)?.[1]);
const version_name = /versionName\s*=\s*"([^"]+)"/.exec(gradleSrc)?.[1];
if (!Number.isFinite(version_code) || !version_name) throw new Error("build.gradle.kts 에서 versionCode/versionName 을 못 읽었어요");

if (!process.env.ANDROID_HOME && !process.env.ANDROID_SDK_ROOT && process.env.LOCALAPPDATA) {
  const sdk = join(process.env.LOCALAPPDATA, "Android", "Sdk");
  if (existsSync(sdk)) process.env.ANDROID_HOME = sdk;
}
const win = process.platform === "win32";
const r = spawnSync(join(shell, win ? "gradlew.bat" : "gradlew"), ["assembleRelease"], { cwd: shell, stdio: "inherit", shell: win });
if (r.status !== 0) process.exit(r.status ?? 1);

const apk = join(shell, "app", "build", "outputs", "apk", "release", "app-release.apk");
if (!existsSync(apk)) throw new Error(`산출 APK 가 없어요(서명 설정이 빠지면 app-release-unsigned.apk 가 나와요): ${apk}`);
mkdirSync(outDir, { recursive: true });
const dest = join(outDir, "brise-shell.apk");
copyFileSync(apk, dest);
const buf = readFileSync(dest);
const meta = { version_code, version_name, sha256: createHash("sha256").update(buf).digest("hex"), size_bytes: statSync(dest).size };
writeFileSync(join(outDir, "shell.json"), JSON.stringify(meta, null, 2) + "\n");
console.log("shell.json", meta);
