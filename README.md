# Carrier IMS Desktop

桌面版 `Carrier IMS for Pixel`（macOS 优先），用于通过 USB/ADB 辅助管理 Pixel 设备的运营商与 IMS 相关配置。

> [!WARNING]
> 当前为**第一个公开版本（Early Preview）**。
> 由于作者个人精力有限，**尚未完成完整机型与场景的实机回归测试**，请勿直接用于生产或关键设备。

## 当前状态

- 版本阶段：`v0.x`（功能验证期）
- 适用平台：`macOS`（优先）
- 风险提示：可能存在兼容性问题、交互缺陷或未覆盖的异常场景

## 建议使用方式

- 优先在测试机使用
- 使用前备份关键数据与配置
- 遇到问题请提交 Issue（附设备型号、系统版本、复现步骤、日志）

## 本地开发

```bash
npm install
npm run tauri dev
```
