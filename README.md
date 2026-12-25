# PolyTri · 3D 三角拼图（H5）

基于 **Vite + TypeScript + Three.js** 构建的移动端竖屏 3D 超休闲益智拼图游戏。纯程序化几何体与 Web Audio 合成音效，无重型外部模型依赖，含全部 30 个已校验关卡总首包（gzip）约 **150 KB**。

## 常用命令

```bash
# 安装依赖
npm install

# 本地开发预览（支持局域网手机真机访问）
npm run dev

# 类型检查 + 生产构建（输出到 dist/）
npm run build

# 预览生产构建产物
npm run preview

# 重新生成并校验 30 关静态数据（Exact-Cover 回溯求解 + 流形检查 + 彩虹均衡配色）
node scripts/generate_levels.mjs
```

## 目录结构

```
├── public/
│   ├── manifest.webmanifest   # PWA 安装清单
│   ├── sw.js                  # 离线缓存 Service Worker
│   ├── icon.svg               # 矢量图标
│   ├── icon-192.png           # PWA 图标 (192x192)
│   ├── icon-512.png           # PWA 图标 (512x512)
│   └── apple-touch-icon.png   # iOS 主屏幕图标 (180x180)
├── scripts/
│   └── generate_levels.mjs    # 关卡切割生成 + 解数校验脚本
└── src/
    ├── core/
    │   ├── triGrid.ts         # 奇偶三角网格数学库与校验器
    │   ├── audio.ts           # Web Audio 合成音效 + 震动反馈
    │   ├── analytics.ts       # 可插拔埋点适配器（本地环形缓存 + sendBeacon 预留）
    │   └── types.ts           # 关卡与存档类型定义
    ├── levels/
    │   ├── levels.json        # 30 个校验通过关卡（Lv.1–30，含镂空关卡）
    │   └── levels.ts          # 关卡导出与开发环境自检
    ├── game/
    │   ├── geometry.ts        # 倒角积木 + 无缝闭环挤出凹槽底板
    │   ├── layout.ts          # 自适应竖屏构图与待选区紧凑排版
    │   ├── hint.ts            # 无冲突提示规划器（自动退回阻挡块）
    │   └── engine.ts          # Three.js 场景、防遮挡拖拽、波纹/彩屑动效、WebGL 恢复
    ├── ui/
    │   └── hud.ts             # 顶/底 HUD、30 关抽屉、设置弹窗、提示补充预留
    ├── styles.css
    └── main.ts
```

## 埋点接入说明

默认事件（`game_load_complete`、`level_start`、`level_complete`、`level_abandon`、`hint_refill_click`）会缓存在 `localStorage["polytri_analytics_v1"]` 并触发 `polytri:analytics` 自定义事件。上线时只需在 HTML 顶部注入上报端点即可自动启用 `navigator.sendBeacon` 上报：

```html
<script>
  window.POLYTRI_ANALYTICS_ENDPOINT = 'https://your-domain.com/api/events';
</script>
```

## 静态部署

`npm run build` 产出的 `dist/` 目录为纯静态站点，可直接部署到 **Cloudflare Pages**、**Vercel**、**Netlify** 或任意 Nginx / OSS 静态托管服务（建议启用 HTTPS 以支持 PWA 主屏幕安装与 Service Worker 离线缓存）。
