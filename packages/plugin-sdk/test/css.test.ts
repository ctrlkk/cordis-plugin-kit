import { expect, test } from "vitest";
import { compilePluginCss } from "../src/css.ts";

const encode = (css: string) => new TextEncoder().encode(css);

test("插件独立构建时，同名样式表的局部类不会冲突", () => {
  const source = encode(".toolbar :global(.field) { margin: 0; }");
  const logging = compilePluginCss("logging/client/src/style.module.css", source);
  const notes = compilePluginCss("notes/client/src/style.module.css", source);

  expect(logging.classes.toolbar).not.toBe(notes.classes.toolbar);
  expect(logging.css).toContain(`.${logging.classes.toolbar} .field`);
  expect(notes.css).toContain(`.${notes.classes.toolbar} .field`);
  expect(compilePluginCss("logging\\client\\src\\style.module.css", source)).toEqual(logging);
});

test("插件样式不能直接匹配公共元素或公共类", () => {
  for (const selector of ["button", ":global(.field)", ".toolbar, :global(.field)"]) {
    expect(() =>
      compilePluginCss("logging/client/src/style.module.css", encode(`${selector} { margin: 0; }`)),
    ).toThrow();
  }
});
