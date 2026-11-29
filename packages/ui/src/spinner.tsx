/** 加载指示：约 18px 旋转圆环，配合 `aria-busy` 使用。 */
export function Spinner({ label }: { label?: string }) {
  return <output className="spinner" aria-label={label ?? "加载中"} />;
}
