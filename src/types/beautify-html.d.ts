declare module "js-beautify/js/lib/beautify-html" {
  import type { HTMLBeautifyOptions } from "js-beautify";
  export function html_beautify(source: string, options?: HTMLBeautifyOptions): string;
  const mod: { html_beautify: typeof html_beautify };
  export default mod;
}
