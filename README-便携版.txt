LUMA STUDIO 15.0 便携版

启动
1. 双击 启动项目.bat。
2. 等待浏览器打开本地页面（默认 http://127.0.0.1:5174/）。
3. 使用时不要关闭黑色服务器窗口。
4. 关闭黑色窗口即可停止服务。

本版本包含 runtime\node.exe，不需要目标电脑预装 Node.js。
请勿直接双击 index.html；页面依赖 assets 文件夹和本地 HTTP 服务。
如果 5174 已被占用，server.cjs 会自动尝试下一个端口，并在黑色窗口显示实际地址。

AI 修改指南
- 页面结构和文字：编辑 index.html。
- 主交互逻辑：编辑 assets\index-CP2MTzQh.js（这是构建后的单文件，修改前建议备份）。
- 样式：编辑 assets\index-DNqYTAm5.css。
- 本地服务：编辑 server.cjs。
- 启动方式：编辑 启动项目.bat 或 start-luma.cmd。
- 修改后重新启动，并在浏览器按 Ctrl+F5。
- 不要把 API Key 写进文件；在网页设置中输入，Key 只保存在当前浏览器本地。
- 给 AI 的任务应说明：修改哪个文件、期望行为、不能破坏的功能，以及如何验证。
