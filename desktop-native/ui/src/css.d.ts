// SPDX-License-Identifier: GPL-3.0-only
// Vite 把 `import './theme.css'` 当副作用样式引入；TS 默认不认识 .css 模块，
// 于是 side-effect import 报 TS2882。这里只声明模块存在，不声明任何导出——
// 样式表不是数据源，不能通过 import 拿到值（那会制造第二个真源）。
declare module '*.css';
