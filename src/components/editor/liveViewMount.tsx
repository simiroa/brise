import { createRoot } from "react-dom/client";
import { LiveViewCard, type LiveViewCardProps } from "./LiveViewCard";

/** 카드(React)를 NodeView 안에 올린다 — 편집기 부팅 밖(지연 로드). */
export function mountLiveView(host: HTMLElement, first: LiveViewCardProps) {
  const root = createRoot(host);
  let props = first;
  const draw = () => root.render(<LiveViewCard {...props} />);
  draw();
  return {
    set(next: { source: string; open: boolean }) {
      if (next.source === props.source && next.open === props.open) return;
      props = { ...props, ...next };
      draw();
    },
    unmount: () => root.unmount(),
  };
}
