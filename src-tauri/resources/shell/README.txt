폰 앱(셸) 릴리즈 APK 자리. npm run build:shell 이 brise-shell.apk · shell.json 을 여기에 만든다(둘 다 gitignore).
이 파일은 tauri.conf.json 의 resources 글롭이 항상 하나는 맞도록 두는 자리표시다 — 지우면 APK 없는 cargo build 가 깨진다.
