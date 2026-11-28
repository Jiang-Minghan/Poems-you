# 诗库来源与构建说明

本目录的 `corpus.txt`、`corpus-h1.bin`、`corpus-h2.bin`、`pair-h1.bin`、`pair-h2.bin`
由开源数据集 [Werneror/Poetry](https://github.com/Werneror/Poetry) 生成。
该数据集采用 MIT License，收录从先秦到近现代的 853,385 首古诗词，按朝代存放在 CSV 中。

## 数据规格

- 读取数据集中的全部 `*.csv`（题目、朝代、作者、内容四列），支持带逗号、换行和转义引号的字段。
- 按逗号、句号、问号、叹号、冒号、分号断句；顿号、间隔号、空格按句内停顿去掉，不拆句。
- 繁体统一转为简体；只保留长度为 5 字或 7 字的纯汉字单句。
- 去重后共 **6,452,193** 条诗句，`corpus.txt` 约 124 MB。
- 同诗相邻句 **5,631,730** 组：同一首诗里任意相邻的两句，只要都是 5 字或 7 字且等长就收录。不再只取 1–2、3–4 联位，避免古风、歌行和断句错位造成误判。
- 服务端加载 `corpus-h1.part-1/2.bin`、`corpus-h2.part-1/2.bin`（诗句索引）和
  `pair-h1.bin` / `pair-h2.bin`（合法上下句索引），启动时不会把检索库读进内存。
- 源码目录保留完整 `corpus-h1.bin` / `corpus-h2.bin`；部署包使用更小的两段分卷。
- 寻句页按需读取 `couplet-search.part-1..6.tsv.gz`，每次请求扫描一份分卷，避免常驻大数组。
- `corpus.txt` / `couplet-search.tsv` 是可读、可审计的源数据；公开部署包只带哈希索引和 6 个压缩分卷。
- 额外合并 chinese-poetry 的常用异文，并用 `data/standard-poems.json` 补齐《海棠》《渡荆门送别》《饮中八仙歌》《琵琶行》《上李邕》《月下独酌》《过零丁洋》《茅屋为秋风所破歌》《长恨歌》的标准版本。
- `data/char-variants.json` 由 opencc 与人工异体表生成（约 2,900 条），把繁体、异体统一成规范简体；服务端在出题、猜测、寻句时都用同一张表归一输入。
- `data/lines.bin` 是规范诗句的 UTF-16 紧凑表，用于「整联只错一个字」时的模糊纠正；只在精确匹配失败后才扫描，命中后把答案校正成库里的规范文本。

## 重新生成

在游戏根目录运行：

```bash
npm install --prefix tools opencc-js
node tools/build-werner-corpus.mjs "C:/path/to/Poetry-master/Poetry-master" ./data/corpus.txt
```

构建脚本依赖开发目录里的 `opencc-js`，游戏运行本身不依赖它。原数据集中的 `?` 是数据源对生僻字的替换，不是构建损坏。
