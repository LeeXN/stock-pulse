# Chrome Web Store 上架素材

## Stock Pulse v1.5.1

| 字段 | 内容 |
| --- | --- |
| 名称 | Stock Pulse - K线行情助手 |
| 语言 | 简体中文 |
| 分类 | 工具 |
| 简短说明 | 在 Chrome 侧边栏查看多市场 K 线、管理自选与交易，设置行情预警、比较持仓收益，并用自选 AI 模型辅助研究。 |
| 版本 | 1.5.1 |

- [含 v1.5.1 升级提醒的详细介绍](marketing/v1.5.1/STORE_DESCRIPTION_ZH.txt)
- [v1.5.1 版本更新纯文本](marketing/v1.5.1/UPDATE_ZH.txt)
- [五张商店截图及上传顺序](marketing/v1.5.0/README.md)
- [128 × 128 图标](../icons/icon128.png)

## 商店隐私披露

单一用途是在浏览器侧边栏查看市场行情、记录个人交易，并使用自选 AI 服务辅助研究。

| 权限 | 用途 |
| --- | --- |
| `storage` | 在本机保存自选、持仓、预警、AI 历史和设置 |
| `alarms` | 定时刷新浏览器工具栏行情角标 |
| `sidePanel` | 在浏览器侧边栏显示扩展主界面 |
| `contextMenus` | 将网页上选中的股票代码加入自选，或打开行情详情 |
| 行情站点 Host 权限 | 查询标的、K 线、汇率、财务与公告 |
| 模型站点 Host 权限 | 用户调用 AI 或 OCR 时请求配置的服务 |

行情请求会把标的代码等必要信息发送给行情源。AI 请求会把所选标的的分析上下文、用户输入和相关对话发给配置的模型服务，OCR 请求会发出所选图片。配置 CORS 代理时，这些模型请求经代理转发。扩展作者没有运行数据收集服务器。

公开隐私政策目前托管在 [Stock Pulse 隐私政策站点](https://leexn.github.io/stock-pulse-privacy/)。提交审核前，应将站点内容同步到本仓库的 [新版隐私政策](../privacy.html)，并在商店后台核对第三方数据处理披露。

## 上传文件

从 [v1.5.1 Release](https://github.com/LeeXN/stock-pulse/releases/tag/v1.5.1) 下载 `stock-pulse-v1.5.1-webstore.zip`，在 [开发者后台](https://chrome.google.com/webstore/devconsole/) 更新 [已有商店条目](https://chromewebstore.google.com/detail/cgibhfcnjohepmllgndmedjbbmfdjlbe)。将 ZIP 原样上传，在详细介绍里加上升级提醒，核对隐私披露后提交审核。

官方参考见 [扩展打包](https://developer.chrome.com/docs/webstore/prepare)、[图片规格](https://developer.chrome.com/docs/webstore/images) 与 [更新既有条目](https://developer.chrome.com/docs/webstore/update)。
