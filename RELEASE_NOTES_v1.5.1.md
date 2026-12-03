# Stock Pulse v1.5.1

发布于 2026-12-03。

**升级后，如果你使用 AI 分析或截图识别，请在「设置 → AI / 大模型」确认服务商、API 地址及代理，再重新填写一次 API Key。**

## 本次更新

- API Key 现在与已配置的服务商、API 地址及代理绑定。连接测试、AI 对话和截图识别只在 Key 与当前设置匹配时才发起请求。
- 恢复备份时，扩展仅启用与恢复后的连接配置匹配的 Key。旧备份中的 Key 需要重新填写。

## 下载与安装

| 附件 | 用途 |
| --- | --- |
| `stock-pulse-v1.5.1-install.zip` | 解压后在 Chrome 开发者模式下加载 |
| `stock-pulse-v1.5.1-webstore.zip` | 上传 Chrome Web Store |
| `stock-pulse-v1.5.1.crx` | 供允许商店外安装的环境使用的本地签名 CRX3 |
| `SHA256SUMS` 和 `BUILD.json` | 附件校验值和构建来源 |

解压版可覆盖原扩展目录中的运行文件，再在管理页点击「重新加载」。详细步骤见 [安装与更新](https://github.com/LeeXN/stock-pulse/blob/v1.5.1/docs/INSTALLATION.md)。

## 验证

- 46 项自动化测试通过。构建校验 JavaScript 语法、ZIP 内容和 CRX3 格式。
- 在独立的 Chromium 配置中用假 Key 验证旧版配置、服务商切换、API 地址或代理变更、连接测试和备份导入。
