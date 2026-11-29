# 0.4.0 — 搜得动整个 GitHub，关注项会提醒更新

0.3.0 的搜索只能搜到"打了 dsh-plugin 标签"的仓库，搜 `y2a-auto` 是 0 条；"我关注的"只会说"有变化"，不告诉你变了什么、你看过没有。这一版把这两件事都补上。

## 新增

- **能搜整个 GitHub**：搜索屏不再只搜插件目录。左栏还是本地三千多条的即时命中，右栏改成 GitHub 全站实时搜索（`fork:false`，不带 `topic:dsh-plugin`），插件、软件、脚本都能搜出来。
- **插件和软件分得开**：不算插件的行标一个虚线的「非插件」角标，并且不给「安装」按钮——点开去 GitHub 看。判据只有两条：仓库名里有 `dsh`，或描述里有 DeepSeek Harness。
- **搜索结果合成一列**：本地命中和全站结果不再左右分开，按本地前 15 条打头、全站补在中间、本地剩下的接在后面；每行用「全站」角标标出它是实时搜来的，避免同一个仓库出现两次。
- **关注项提醒更新，还带更新日志**：关注之后有新版本，那一行挂 `↑ v1.2.3`、卡片标题写「N 个更新」，点「已读」清零；行里点「更新日志」直接看 GitHub 最近几个 release 的正文，一个 release 都没有就退回仓库根上的 `CHANGELOG.md`。第一次关注只记基线，不会刚点 ☆ 就满屏报警。
- **「我安装的」页签**：「我关注的」右上多了页签，另一个是「我安装的」——读本机 profile 里装了什么，拿本地版本跟 npm 的 `latest` 比，落后的行挂 `↑ 新版号`，一样能展开看更新日志、点「已读」清零。页签选在哪个记在 `localStorage`（`ddp.watchTab`），下次打开还在那页；列表超出高度时自己滚，不必先把卡片拖高。
- **npm 包也能关注**：输入框收 `owner/repo`、GitHub 链接、npm 包名或 npm 链接；npm 的看 `dist-tags.latest`，包里有 `repository` 就顺带取 GitHub 的 release 正文。
- **搜索词更准**：多词默认按 AND 搜（`y2a auto` 不会混进一堆 auto），AND 一条都没有时才退回 OR；宿主检索只把英文标识符交给 GitHub，中文词留给本地匹配。

## 接口变化

- `GET /api/daily-consult.search` 新增 `scope=all`，回包多 `scope` 字段；不传时仍是老的插件模式，老调用不受影响。
- `GET /api/daily-consult.watch` 回包多 `updates` / `unread` / `installed` / `installedUnread`，每条关注项多 `wkey` / `ackedTag` / `hasUpdate` / `notes`；`installed.items` 每条带 `key` / `latest` / `hasUpdate` / `tag` / `notes`。
- 新增 `GET /api/daily-consult.watch.log`（更新日志，按需拉取，30 分钟缓存）与 `POST /api/daily-consult.watch.ack`（记已读）。

## 升级需知

- 关注列表现在按 `gh:owner/repo` 或 `npm:包名` 记键。升级后第一次打开会把当前版本记成基线——**升级前就有的更新不会补报**，之后的新版本才会提醒。
- 已关注的纯文字项以前会被拒（只收 `owner/repo`），现在会当成 npm 包名去查；查不到就标「查不到」，不影响别的关注项。
- 全站搜索会消耗 GitHub 搜索额度：未登录 10 次/分、带令牌 30 次/分。⚙ 里的令牌仍然有效，填了之后全量也能从 660 条翻到 1000 条。

## 已知限制

- 全站搜索走 GitHub 的仓库搜索，匹配的是名称、描述和 README 里的词，**不读代码内容**；中文仓库名能搜到，但中文描述里的词命中率一般。
- 「我安装的」只看本机 profile 的 `node_modules`，靠包里的 `repository` 字段找仓库；没写 repository 又没发 release 的包，只有版本号没有日志。
- 更新日志只看 GitHub release 与仓库根上的 `CHANGELOG.md`，子目录里的、别的文件名的不看。

## 安装

```bash
dsh plugin add dsh-daily-push
```
