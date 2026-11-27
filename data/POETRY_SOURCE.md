# 诗库来源与构建说明

本目录的 `corpus.txt`、`corpus-h1.bin`、`corpus-h2.bin` 由开源数据集
[chinese-poetry/chinese-poetry](https://github.com/chinese-poetry/chinese-poetry)
生成，原数据集采用 MIT License（Copyright © 2016 JackeyGao）。

## 收录范围

只收录诗词曲类内容，不收录散文、蒙学、经部等：

- 全唐诗（含该仓库 `全唐诗` 目录中的唐、宋诗数据）
- 御定全唐詩
- 宋词
- 元曲
- 五代诗词（花间集、南唐词）
- 诗经
- 楚辞
- 曹操诗集
- 纳兰性德
- 水墨唐诗
- 汉魏六朝诗（通过 [snowtraces/poetry-source](https://github.com/snowtraces/poetry-source) 的公开只读 API 补充）

明确排除：论语、蒙学、四书五经、幽梦影、rank、loader、images。

汉魏六朝补充数据由 `tools/fetch-pre-tang.mjs` 抓取，快照保存在 `data/poetry-supplement.json`；主要覆盖汉、三国、晋、南北朝、隋。另手工补入曹丕《芙蓉池作》等 9 组名联，解决 chinese-poetry 原数据集不含汉魏六朝的问题。

## 数据规格

- 所有句子先做繁简转换（繁体 → 简体），再按逗号、句号等断句；顿号、间隔号按句内停顿去掉，不拆句。
- 只保留长度为 5 字或 7 字的纯汉字单句。
- 去重后共 **2,701,143** 条诗句，`corpus.txt` 约 51 MB。
- 同诗合法联句 **1,209,148** 组：格律诗只取 1–2、3–4、5–6… 联位；词曲按相邻句取。
- 服务端不逐条加载 51 MB 文本，而是加载 `corpus-h1.bin` / `corpus-h2.bin`
  两个 32 位哈希索引，以及 `pair-h1.bin` / `pair-h2.bin` 联句索引。
- 寻句工具读取 `couplet-search.tsv.gz`（1,209,148 组联句）。
- `corpus.txt` / `couplet-search.tsv` 是可读、可审计的源数据；公开部署包只带索引和压缩检索库。

## 重新生成

在游戏根目录运行：

```bash
npm install --prefix tools opencc-js
node tools/build-poetry-corpus.mjs "D:/path/to/chinese-poetry-master" ./data/corpus.txt
```

构建脚本依赖开发目录里的 `opencc-js`，游戏运行本身不依赖它。
