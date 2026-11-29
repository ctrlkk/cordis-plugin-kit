/** 构建器只 external 这些模块；浏览器加载器必须提供同一组实现。 */
export const sharedModuleNames = [
  "react",
  "react/jsx-runtime",
  "react-dom",
  "react-dom/client",
  "@deepseek-ai/cordis",
  "cordis-ui",
] as const;

export type SharedModuleName = (typeof sharedModuleNames)[number];
