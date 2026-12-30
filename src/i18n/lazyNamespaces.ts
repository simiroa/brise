// 부팅 사전에서 뺀 네임스페이스 — 쓰는 지연 청크가 이 모듈을 import 하면 그 청크에 세 언어가 함께 실려 온다(요청이 늘지 않는다).
// 데스크톱 사이드바 챗의 문장 제안(ghost)과 설정 "폰 앱 설치" 카드(phoneInstall) — 폰 부팅에 실을 이유가 없다. locale-*.ts 의 제외 목록과 짝이다.
import ko from "./ko/ghost.json";
import en from "./en/ghost.json";
import fr from "./fr/ghost.json";
import koSe from "./ko/mobileSheetEdit.json";
import enSe from "./en/mobileSheetEdit.json";
import frSe from "./fr/mobileSheetEdit.json";
import koHt from "./ko/htmlTools.json";
import enHt from "./en/htmlTools.json";
import frHt from "./fr/htmlTools.json";
import { addNamespace } from "./locales";

import koPi from "./ko/phoneInstall.json";
import enPi from "./en/phoneInstall.json";
import frPi from "./fr/phoneInstall.json";

addNamespace("ghost", { ko, en, fr });
addNamespace("phoneInstall", { ko: koPi, en: enPi, fr: frPi });
addNamespace("htmlTools", { ko: koHt, en: enHt, fr: frHt }); // HTML 섹션 상단 도구(바로가기·찾기·AI) — 데스크톱 전용
addNamespace("mobileSheetEdit", { ko: koSe, en: enSe, fr: frSe }); // 폰 시트 값 입력 — 부팅에 실을 이유가 없다
