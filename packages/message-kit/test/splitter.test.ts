import { describe, expect, it } from "vitest";
import { cleanMessage, splitMessage } from "../src/splitter.ts";

describe("cleanMessage", () => {
  it("移除旁白并保留完整标点", () => {
    expect(cleanMessage("（压低声音）今天很好。[短暂停顿]明天也好！")).toBe("今天很好。明天也好！");
  });

  it("内容只有旁白时返回兜底回复", () => {
    expect(cleanMessage("（沉默了一会儿）")).toBe("呃呃");
  });

  it("清理旁白时保留 Markdown 链接标签", () => {
    const text = "来源：[Pixiv 作品页](https://www.pixiv.net/artworks/118467929)，作者 Pikas。";

    expect(cleanMessage(text)).toBe(text);
  });

  it("关闭括号旁白清洗时保留原文和颜文字", () => {
    expect(cleanMessage("（轻声）你好。(≧▽≦)", false)).toBe("（轻声）你好。(≧▽≦)");
    expect(cleanMessage("（沉默了一会儿）", false)).toBe("（沉默了一会儿）");
  });
});

describe("splitMessage", () => {
  it("只为发送分段并移除片段末尾标点", () => {
    const cleanedText = cleanMessage("（轻声）今天很好。明天也好！");

    expect(cleanedText).toBe("今天很好。明天也好！");
    expect(splitMessage(cleanedText, { maxSplitNum: 2 })).toEqual(["今天很好", "明天也好！"]);
  });

  it("句数未超过消息条数上限时每句单独发送", () => {
    expect(splitMessage("啰、啰嗦！那是妾身大方，赏汝的呀……哼。")).toEqual([
      "啰、啰嗦！",
      "那是妾身大方，赏汝的呀……",
      "哼",
    ]);
    expect(splitMessage("你好。再见！", { maxSplitNum: 5 })).toEqual(["你好", "再见！"]);
  });

  it("超过消息条数上限时选择整体长度偏差最小的连续分组", () => {
    // 各句长度为 2、2、4、6、2；局部合并得到 8、6、2，整体最优为 4、4、8。
    expect(splitMessage("嗯！好！知道啦！明天再说吧！行！")).toEqual(["嗯！好！", "知道啦！", "明天再说吧！行！"]);
  });

  it("等长句子均衡分组，不把剩余句子全部放在最后一条", () => {
    expect(splitMessage("第一句。第二句。第三句。第四句。第五句。第六句。")).toEqual([
      "第一句。第二句",
      "第三句。第四句",
      "第五句。第六句",
    ]);
  });

  it("组内跨段落保留一个空格，组首不添加空格", () => {
    const text = "甲！乙！\r\n\r\n丙！丁！";

    expect(splitMessage(text, { maxSplitNum: 1 })).toEqual(["甲！乙！ 丙！丁！"]);
    expect(splitMessage(text, { maxSplitNum: 2 })).toEqual(["甲！乙！", "丙！丁！"]);
  });

  it("不再隐式清理旁白", () => {
    expect(splitMessage("（轻声）你好。")).toEqual(["（轻声）你好"]);
  });

  it("保护颜文字并在分段后恢复", () => {
    const result = splitMessage("好耶！(≧▽≦)明天见。", { maxSplitNum: 2 });

    expect(result.join("")).toContain("(≧▽≦)");
    expect(result.join("")).not.toContain("__KAOMOJI_");
  });

  it("句子数量溢出时返回保留标点的完整文本", () => {
    expect(
      splitMessage("第一句。(≧▽≦)第二句。", {
        maxSentenceNum: 1,
      }),
    ).toEqual(["第一句。(≧▽≦)第二句。"]);
  });

  it.each([
    "他说：“你好。明天见！”然后走了。",
    "她说：‘真的？不是吧！’我点了点头。",
    "标题「黑子变小了！」很好看。",
    "标题『第一句。第二句！』很好看。",
    '他说："Hello! Really?"然后走了。',
    "他说：'Don't panic! It's fine?'然后走了。",
    "他说：“她回答『好！』，然后走了。”我记下来了。",
    "说明（第一句。第二句！）写在这里。",
    "说明(第一句。第二句！)写在这里。",
    "说明[第一句。第二句！]写在这里。",
    "说明【第一句。第二句！】写在这里。",
    "作品《第一句。第二句！》很好看。",
  ])("保护成对结构内部的标点：%s", (text) => {
    expect(splitMessage(text)).toEqual([text.slice(0, -1)]);
  });

  it("在全文上识别引号，保留引号内部的换行和空行", () => {
    const text = "合成长图 1200×5524，来源 pixiv 129978131「黑子变小了！\n」";
    expect(splitMessage(text)).toEqual([text]);

    const quote = "他说：“第一句。\n\n第二句！”";
    expect(splitMessage(`${quote}\n下一段。`)).toEqual([quote, "下一段"]);
  });

  it.each([
    ["什么???真的假的!!!", ["什么???", "真的假的!!!"]],
    ["什么？？？真的假的！！！", ["什么？？？", "真的假的！！！"]],
    ["啊？！你认真的？", ["啊？！", "你认真的？"]],
    ["真的吗?!？！再想想！", ["真的吗?!？！", "再想想！"]],
    ["等等……算了。", ["等等……", "算了"]],
    ["等等...算了。", ["等等...", "算了"]],
    ["等等……？！真的。。", ["等等……？！", "真的。。"]],
  ])("连续标点整体生成边界：%s", (text, expected) => {
    expect(splitMessage(text)).toEqual(expected);
  });

  it("连续标点和引用内部句子不虚增句数", () => {
    expect(splitMessage("啊？？？！！！", { maxSentenceNum: 1 })).toEqual(["啊？？？！！！"]);
    expect(splitMessage("他说：“第一句。第二句！第三句？”", { maxSentenceNum: 1 })).toEqual([
      "他说：“第一句。第二句！第三句？”",
    ]);
  });

  it("不把英文缩写、小数和域名里的句点当作消息边界", () => {
    expect(splitMessage("Mr. Smith 的版本是 1.2，网站是 example.com。下一句！")).toEqual([
      "Mr. Smith 的版本是 1.2，网站是 example.com",
      "下一句！",
    ]);
  });

  it("英文单词内部和词尾的 apostrophe 不会打开引号", () => {
    expect(splitMessage("Don't panic! It's fine? dogs' toys!")).toEqual(["Don't panic!", "It's fine?", "dogs' toys!"]);
    expect(splitMessage("Don’t panic! It’s fine?")).toEqual(["Don’t panic!", "It’s fine?"]);
  });

  it("中文之间的单引号正常配对，不会被误判为英文撇号", () => {
    expect(splitMessage("她把‘你好’称为招呼。下一句！末句？")).toEqual(["她把‘你好’称为招呼", "下一句！", "末句？"]);
    expect(splitMessage("他说'你好。明天见！'然后走了。下一句！")).toEqual([
      "他说'你好。明天见！'然后走了",
      "下一句！",
    ]);
  });

  it("引号内的字面括号不会阻止外层引号闭合", () => {
    expect(splitMessage("他说：“输入 ( 即可。”下一句。末句！")).toEqual(["他说：“输入 ( 即可。”下一句", "末句！"]);
  });

  it.each([":(", ":-(", ":)", ";)", ":(("])("将 %s 识别为表情而不是括号结构", (face) => {
    expect(splitMessage(`难过 ${face} 今天不好。明天会好！后天也好？`)).toEqual([
      `难过 ${face} 今天不好`,
      "明天会好！",
      "后天也好？",
    ]);
  });

  it("转义引号和标点不参与结构识别", () => {
    expect(splitMessage('这是\\"普通文本！下一句。')).toEqual(['这是\\"普通文本！', "下一句"]);
    expect(splitMessage('他说："保留\\"引号！"\n下一段。')).toEqual(['他说："保留\\"引号！"', "下一段"]);
  });

  it("保护行内代码，包括不同长度的反引号和内部换行", () => {
    const text = '运行 `say("你好！")`，再看 ``a`b?\nc!``。下一句！';
    expect(splitMessage(text)).toEqual(['运行 `say("你好！")`，再看 ``a`b?\nc!``', "下一句！"]);
  });

  it.each(["```", "~~~"])("保护 %s 代码围栏，不把代码内的标点和引号当作边界", (fence) => {
    const code = `${fence}ts\nconst text = "${fence}";\n  // “你好？！\n\n${fence}`;
    expect(splitMessage(`代码：\n${code}\n完成。`)).toEqual(["代码：", code, "完成"]);
  });

  it("围栏只能由同字符、足够长的独立行闭合", () => {
    const code = "````md\n```\n错误？！\n~~~~\n`````";
    expect(splitMessage(`${code}\n完成。`)).toEqual([code, "完成"]);
  });

  it("合并代码块与普通文字时仍保留围栏前后的换行", () => {
    const text = "代码：\n```ts\nconst value = 1;\n```\n完成。";
    expect(splitMessage(text, { maxSplitNum: 1 })).toEqual([text.slice(0, -1)]);
  });

  it("保护 Markdown 链接标签及包含查询参数的地址", () => {
    const text = "查看[说明？！](https://example.com/search?q=hello!&page=1)。下一句！";
    expect(splitMessage(text)).toEqual([text.slice(0, text.indexOf("。")), "下一句！"]);
  });

  it("保护裸链接内部的问号，并识别链接后的句末标点", () => {
    expect(splitMessage("地址 https://example.com/search?q=hello!&page=1！然后呢？")).toEqual([
      "地址 https://example.com/search?q=hello!&page=1！",
      "然后呢？",
    ]);
    expect(splitMessage("访问 https://example.com/path? 下一句！")).toEqual([
      "访问 https://example.com/path?",
      "下一句！",
    ]);
  });

  it("URL 内允许撇号，单引号包裹 URL 时仍能正确闭合", () => {
    expect(splitMessage("访问 https://example.com/'90s。下一句！末句？")).toEqual([
      "访问 https://example.com/'90s",
      "下一句！",
      "末句？",
    ]);
    expect(splitMessage("访问 'https://example.com/'90s'。下一句！")).toEqual([
      "访问 'https://example.com/'90s'",
      "下一句！",
    ]);
  });

  it.each([
    "他说：“没说完！\n第二行？",
    "说明（没写完。\n第二行！",
    "代码 `没有结束！\n第二行？",
    "```ts\n没有结束！\n第二行？",
    "他说：“没说完。",
    "代码 `没有结束。",
    "```ts\n没有结束。",
  ])("未闭合结构保守地保护剩余文本：%s", (text) => {
    expect(splitMessage(text)).toEqual([text]);
  });

  it("优先在换行处分组，而不是只追求长度均衡", () => {
    expect(splitMessage("甲！\n乙！丙！丁！戊！己！", { maxSplitNum: 2 })).toEqual(["甲！", "乙！丙！丁！戊！己！"]);
  });

  it("空行的切分优先级高于普通换行", () => {
    expect(splitMessage("甲！\n\n乙！\n丙！丁！戊！己！", { maxSplitNum: 2 })).toEqual([
      "甲！",
      "乙！ 丙！丁！戊！己！",
    ]);
  });

  it("保护结构内的换行不参与分组优先级", () => {
    expect(splitMessage("甲！「乙！\n丙！」丁！\n戊！己！", { maxSplitNum: 2 })).toEqual([
      "甲！「乙！\n丙！」丁！",
      "戊！己！",
    ]);
  });

  it("不再引入颜文字占位符，原文中的同名字符串保持不变", () => {
    expect(splitMessage("__KAOMOJI_0__ (≧▽≦)！下一句。", { maxSplitNum: 2 })).toEqual([
      "__KAOMOJI_0__ (≧▽≦)！",
      "下一句",
    ]);
  });

  it("关闭分割时保持原始文本，空白输入也不丢失", () => {
    const text = "“你好！\r\n”\r\n下一句？？？";
    expect(splitMessage(text, { enable: false })).toEqual([text]);
    expect(splitMessage(" \n ")).toEqual([" \n "]);
  });

  it("句数溢出时返回原文", () => {
    const text = "第一句！第二句？";
    expect(splitMessage(text, { maxSentenceNum: 1 })).toEqual([text]);
  });

  it("仍按长度基准的两倍限制中文文本，而不限制英文文本", () => {
    expect(splitMessage("中文内容", { maxLength: 2 })).toEqual(["中文内容"]);
    expect(splitMessage("更长中文内容", { maxLength: 2 })).toEqual(["更长中文内容"]);
    expect(splitMessage("A longer English sentence", { maxLength: 2 })).toEqual(["A longer English sentence"]);
  });
});
