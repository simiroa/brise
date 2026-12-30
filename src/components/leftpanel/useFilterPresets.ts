import { useShallow } from "zustand/react/shallow";
import {
  useSearchStore,
  canonicalPresetAxes,
  pickPresetAxes,
  filterAxesActive,
  FILTER_PRESET_MAX,
  FILTER_PRESET_NAME_MAX,
  type FilterPreset,
  type PresetAxes,
} from "../../stores/search";
import { useSettingsStore } from "../../stores/settings";

/**
 * 저장된 필터 조건(filter-axes W5) — 데스크톱 모달(불러오기·저장·지우기)과 폰 시트(불러오기)가 같이 쓴다.
 * 저장은 settings 스토어의 setSimplePref(낙관적 갱신 + 실패 시 되돌림, 토스트는 call 이). 같은 이름이면 덮어쓴다.
 */
export function useFilterPresets() {
  const presets = useSettingsStore((s) => s.filterPresets);
  const setFilterPresets = useSettingsStore((s) => s.setFilterPresets);
  const current = useSearchStore(useShallow(pickPresetAxes));
  // 양쪽을 같은 함수로 펴서 비교한다 — 필드 순서·빠진 필드 차이로 "같은 조건인데 다르다"가 되지 않게.
  const currentKey = JSON.stringify(canonicalPresetAxes(current));
  const hasAxes = filterAxesActive(current) || current.folderFilter !== null;

  const isActive = (p: FilterPreset) => hasAxes && JSON.stringify(canonicalPresetAxes(p.axes)) === currentKey;
  const apply = (p: FilterPreset) => useSearchStore.getState().applyFilterAxes(isActive(p) ? {} : p.axes);
  const remove = (p: FilterPreset) => void setFilterPresets(presets.filter((x) => x.id !== p.id));
  const full = presets.length >= FILTER_PRESET_MAX;
  /** `given` = 지금 걸린 필터 대신 저장할 묶음(챗 보기의 [저장]). */
  const save = (rawName: string, given?: PresetAxes) => {
    const name = rawName.trim().slice(0, FILTER_PRESET_NAME_MAX);
    if (!name || (!given && !hasAxes)) return;
    const axes = given ?? pickPresetAxes(useSearchStore.getState());
    const same = presets.find((p) => p.name === name);
    if (same) {
      void setFilterPresets(presets.map((p) => (p.id === same.id ? { ...p, axes } : p)));
      return;
    }
    if (full) return;
    void setFilterPresets([...presets, { id: crypto.randomUUID(), name, axes }]);
  };
  return { presets, isActive, apply, remove, save, full, canSave: hasAxes && !full };
}
