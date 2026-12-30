// 폰 습관 탭 전용 문구(mobileHabit) — 부팅 사전에서 뺀다. 습관 탭 청크(MobileHabitsTab)가 이 모듈을 import 하면 세 언어가 함께 실려 온다.
// locale-*.ts 의 제외 목록과 짝이다(lazyNamespaces.ts 와 같은 방식, 그쪽은 ghost·phoneInstall).
import ko from "./ko/mobileHabit.json";
import en from "./en/mobileHabit.json";
import fr from "./fr/mobileHabit.json";
import { addNamespace } from "./locales";

addNamespace("mobileHabit", { ko, en, fr });
