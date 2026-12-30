import knowledgeRaw from "../assets/phrase-packs/knowledge.json";
import koHistoryRaw from "../assets/phrase-packs/ko-history.json";
import { parsePhrasePack, type PhrasePack } from "./phrasePacks";

// phrasePacks.ts 가 동적으로만 부른다 — 정적으로 import 하면 부팅 번들에 되돌아온다.
export default [
  parsePhrasePack(knowledgeRaw, "bundled:knowledge", "bundled"),
  parsePhrasePack(koHistoryRaw, "bundled:ko-history", "bundled"),
].filter((p): p is PhrasePack => p !== null);
