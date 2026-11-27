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

明确排除：论语、蒙学、四书五经、幽梦影、rank、loader、images。

## 数据规格

- 所有句子先做繁简转换（繁体 → 简体），再按标点拆成单句。
- 只保留长度为 5 字或 7 字的纯汉字单句。
- 去重后共 **2,677,503** 条诗句，`corpus.txt` 约 50.6 MB。
- 服务端不逐条加载 50 MB 文本，而是加载 `corpus-h1.bin` / `corpus-h2.bin`
  两个 32 位哈希索引（各约 10.7 MB），用双哈希降低碰撞概率。
- `corpus.txt` 保留为可读、可审计的源数据；公开部署包只需要两个哈希索引。

## 重新生成

在游戏根目录运行：

```bash
npm install --prefix tools opencc-js
node tools/build-poetry-corpus.mjs "D:/path/to/chinese-poetry-master" ./data/corpus.txt
```

构建脚本依赖开发目录里的 `opencc-js`，游戏运行本身不依赖它。
