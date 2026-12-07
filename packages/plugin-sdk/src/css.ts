import { transform } from "lightningcss";

/** 文件名使用插件 ID 和包内路径，使独立构建不共享类名。 */
export function compilePluginCss(filename: string, source: Uint8Array) {
  const { code, exports } = transform({
    filename: filename.replaceAll("\\", "/"),
    code: source,
    cssModules: { pattern: "[hash]_[local]", pure: true },
  });
  const classes = Object.fromEntries(
    Object.entries(exports ?? {}).map(([local, value]) => {
      const names = [value.name];
      for (const composed of value.composes) {
        if (composed.type === "dependency") throw new Error(`${filename} 不支持跨文件 composes`);
        names.push(composed.name);
      }
      return [local, names.join(" ")];
    }),
  );
  return { css: new TextDecoder().decode(code), classes };
}
