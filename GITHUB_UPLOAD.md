# GitHub 上传说明

## 不要上传的文件

下面这些是源码/审计/整包文件，GitHub 网页单文件 25 MB 限制会直接报错：

```text
data/corpus.txt                 约 124 MB
data/couplet-search.tsv         约 133 MB
data/couplet-search.tsv.gz      约 73 MB
data/corpus-h1.bin              约 25.8 MB
data/corpus-h2.bin              约 25.8 MB
shiguang-deploy.zip             约 134 MB
```

`corpus-h1.bin` / `corpus-h2.bin` 在源码目录保留即可；线上已经改用两个分卷。

## 线上真正需要的文件

```text
server.js
public/app.js
public/index.html
public/style.css
public/shared.js
public/palettes.json
public/favicon.svg
public/finder.html
public/finder.js

data/corpus-h1.part-1.bin       约 12.7 MB
data/corpus-h1.part-2.bin       约 12.3 MB
data/corpus-h2.part-1.bin       约 12.3 MB
data/corpus-h2.part-2.bin       约 12.3 MB
data/pair-h1.bin                约 13.8 MB
data/pair-h2.bin                约 13.8 MB
data/char-variants.json         约 60 KB
data/lines.part-1.bin           约 21.7 MB
data/lines.part-2.bin           约 21.7 MB
data/lines.part-3.bin           约 21.7 MB
data/lines.part-4.bin           约 21.7 MB
data/finder-5.part-1.bin            约 21 MB
data/finder-5.part-2.bin            约 21 MB
data/finder-5.part-3.bin            约 10 MB
data/finder-7.part-1.bin            约 21 MB
data/finder-7.part-2.bin            约 21 MB
data/finder-7.part-3.bin            约 21 MB
data/finder-7.part-4.bin            约 14.7 MB
data/couplets.json
data/curated.json
data/famous.json
data/line-meta.json
data/corpus-stats.json
data/POETRY_SOURCE.md
```

这些单文件都低于 25 MB。网页上传时只选这些，不要整包上传 `data/` 目录。

## 网页仍然失败时：用本地 clone

GitHub 提示 “Consider creating the file in a local clone” 时，说明当前网页上传的文件超过了 25 MB。用 Git 本地提交不受网页单文件限制（单文件仍需小于 100 MB）：

```bash
git clone https://github.com/<你的账号>/<仓库名>.git
cd <仓库名>

# 把上面「线上真正需要的文件」复制进来
git add server.js public data
git commit -m "Switch to Werneror/Poetry dataset"
git push
```

第一次 push 需要登录 GitHub；Windows 上 Git Credential Manager 或 GitHub Desktop 会弹出浏览器授权。

## 仓库里已有旧大文件

如果仓库里已经提交过旧的 `corpus-h1.bin`、`corpus-h2.bin`、`corpus.txt` 或完整 `couplet-search.tsv.gz`，先在本地 clone 里移除：

```bash
git rm --cached data/corpus.txt data/corpus-h1.bin data/corpus-h2.bin \
  data/couplet-search.tsv data/couplet-search.tsv.gz 2>/dev/null || true
git add data
git commit -m "Replace full poetry files with split parts"
git push
```

只移除上面这些旧大文件，**不要**执行 `git rm -r --cached data`；那会把新的分卷也一起从提交里去掉。

不要用 Git LFS 作为默认方案：帽子云等平台不一定会在构建时自动拉取 LFS 文件；当前分卷方案不需要 LFS。

## 上传后

1. 帽子云点 **部署**；
2. 打开首页按 Ctrl+F5；
3. 打开 `/finder.html`，用 `7，寒，0，绿，14` 测试；
4. 查询结果超过 50 条时，底部应出现「加载更多」。

`/finder.html` 不在游戏导航里显示，是个人辅助页。
