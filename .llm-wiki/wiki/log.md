# Wiki Update Log

## 2026-12-21

- **observe**: {"relevance":"low","slug":"obs-2026-12-21-pi-pretty-task-1-17-2-release-coarse-ages-and-quiet-idle-ref","title":"pi-pretty-task 1.17.2 release: coarse ages and quiet idle refresh"}

## 2026-12-20

- **observe**: {"relevance":"high","slug":"obs-2026-12-20-release-1-17-1-clipboard-paste-in-the-release-editor","title":"Release 1.17.1: clipboard paste in the release editor"}

## 2026-12-19

- **observe**: {"relevance":"medium","slug":"obs-2026-12-19-pi-pretty-task-summary-widget-framed-and-clickable","title":"pi-pretty-task summary widget framed and clickable"}

## 2026-12-13

- **observe**: {"relevance":"high","slug":"obs-2026-12-13-pi-提示词三层长度与-trace-8000-截断陷阱","title":"pi 提示词三层长度与 trace 8000 截断陷阱"}

## 2026-12-11

- **retro**: {"category":"testing","slug":"card-tests-assert-through-visible-width","title":"Width-limited card cuts the tail a test asserts"}
- **ensure\_page**: {"page_type":"concept","path":"concepts/依赖版本口径本机必须等于-ci","title":"依赖版本口径：本机必须等于 CI"}
- **retro**: {"category":"bugfix","slug":"caret-devdeps-local-green-ci-red","title":"Caret devDeps: local green, CI red, broken release"}

## 2026-12-10

- **retro**: {"category":"process","slug":"rename-fanout-reaches-skills","title":"A settings key rename must reach the pi-plugin skills"}
- **retro**: {"category":"design","slug":"settings-detail-reserved-height","title":"Reserve the settings detail block height so the panel does not jitter"}
- **retro**: {"category":"bugfix","slug":"detach-task-ending-notice-after-reload","title":"A detach task's ending must not notify the next load"}
- **observe**: {"relevance":"high","slug":"obs-2026-12-10-reload-runtime-两次重载真机验收-70-detach-与默认交接","title":"reload_runtime 两次重载真机验收 #70 detach 与默认交接"}
- **observe**: {"relevance":"high","slug":"obs-2026-12-10-70-onreload-detach-落的记录语义与-ci-顺序","title":"#70 onReload detach 落的记录语义与 CI 顺序"}
- **observe**: {"relevance":"high","slug":"obs-2026-12-10-","title":"链重启用例的偶发失败与落盘等待的修正"}
- **retro**: {"category":"pi-core","slug":"reload-runs-only-when-the-turn-is-idle","title":"重载只在回合空闲时执行"}
- **retro**: {"category":"pi-pretty-task","slug":"reload-handover-live-verification-method","title":"重载交接的真机验证方法：别边测边改 src"}
- **ensure\_page**: {"page_type":"synthesis","path":"syntheses/pi-pretty-task-交接结束一条记录的设计待签字","title":"pi-pretty-task 交接：结束一条记录的设计（待签字）"}

## 2026-12-08

- **observe**: {"relevance":"medium","slug":"obs-2026-12-08-readme-不再写环境变量配置-configuration-md-保留为历史参考","title":"README 不再写环境变量配置，configuration.md 保留为历史参考"}

## 2026-12-07

- **retro**: {"category":"devops","slug":"preview-golden-pins-the-environment-not-just-keys","title":"面板预览金样要钉环境，不只是键名"}
- **retro**: {"category":"testing","slug":"ci-red-on-rounded-wall-clock-in-message","title":"CI 红在取整后的墙钟数字被写进断言"}
- **retro**: {"category":"testing","slug":"preview-images-drift-judged-by-text-not-pixels","title":"预览图漂移要用文字层判，像素宽度会被字体度量骗"}
- **retro**: {"category":"architecture","slug":"shortcut-release-bg-wait-is-wait-only","title":"快捷键放走 bg_wait 只中止等待，不搬任务"}
- **retro**: {"category":"bugfix","slug":"npm-ci-npm11-peer-lock-mismatch","title":"本机 npm 11 的 npm ci 与 CI 的 npm 10 结果不同"}
- **observe**: {"relevance":"medium","slug":"obs-2026-12-07-loop-scheduler","title":"命名决策：loop 一名保留，不改 scheduler"}

## 2026-12-06

- **observe**: {"relevance":"high","slug":"obs-2026-12-06-pi-pretty-task-v1-10-0","title":"pi-pretty-task v1.10.0 发布：点分快捷键与按键录制"}
- **observe**: {"relevance":"medium","slug":"obs-2026-12-06-pi-pretty-task-githooks-lint","title":"pi-pretty-task 用 .githooks 在提交前跑 lint"}
- **observe**: {"relevance":"high","slug":"obs-2026-12-06-rtk-npm-run-lint-eslint-biome","title":"rtk 把 npm run lint 改写为 ESLint 包装器，biome 仓库里输出变假报错"}
- **retro**: {"category":"devops","slug":"git-push-tls-unexpected-eof-is-transient","title":"git push 报 TLS unexpected eof 是瞬时故障，等 10 秒重试即可"}
- **retro**: {"category":"devops","slug":"renaming-a-release-same-version-npm-burns-the-number","title":"撤销发布同号重发：GitHub 可以，npm 的版本号永不放开"}
- **retro**: {"category":"bugfix","slug":"panel-input-branch-nested-passes-tests-live-dead","title":"按键分支放错位置：测试全绿、实际不生效"}

## 2026-12-03

- **retro**: {"category":"testing","slug":"unit-tests-read-machine-agent-config","title":"readSettings 不给 agentDir 时单测读的是本机配置"}
- **retro**: {"category":"devops","slug":"lockfile-mirror-resolved-urls","title":"lockfile 里写死镜像地址会让 npm ci 每次重写整份文件"}
- **observe**: {"relevance":"medium","slug":"obs-2026-12-03-ci-250-process-exit","title":"CI 偶发红测根因：测试脚本写完 250 行后立刻 process.exit 丢字节"}
- **ensure\_page**: {"page_type":"synthesis","path":"syntheses/相似插件对比","title":"相似插件对比"}
- **ingest**: {"background":true,"concepts_created":11,"contradictions":2,"entities_created":11,"source_id":"SRC-2026-12-03-011"}
- **ingest**: {"background":true,"concepts_created":12,"contradictions":0,"entities_created":8,"source_id":"SRC-2026-12-03-010"}
- **ingest**: {"background":true,"concepts_created":17,"contradictions":4,"entities_created":11,"source_id":"SRC-2026-12-03-007"}
- **ingest**: {"background":true,"concepts_created":18,"contradictions":2,"entities_created":15,"source_id":"SRC-2026-12-03-008"}
- **ingest**: {"background":true,"concepts_created":16,"contradictions":3,"entities_created":4,"source_id":"SRC-2026-12-03-009"}
- **ingest**: {"background":true,"concepts_created":14,"contradictions":2,"entities_created":10,"source_id":"SRC-2026-12-03-004"}
- **ingest**: {"background":true,"concepts_created":9,"contradictions":0,"entities_created":11,"source_id":"SRC-2026-12-03-005"}
- **ingest**: {"background":true,"concepts_created":12,"contradictions":2,"entities_created":9,"source_id":"SRC-2026-12-03-006"}
- **ingest**: {"background":true,"concepts_created":16,"contradictions":3,"entities_created":4,"source_id":"SRC-2026-12-03-003"}
- **ingest**: {"background":true,"concepts_created":13,"contradictions":3,"entities_created":7,"source_id":"SRC-2026-12-03-002"}
- **ingest**: {"background":true,"concepts_created":13,"contradictions":0,"entities_created":18,"source_id":"SRC-2026-12-03-001"}
- **capture**: {"format":"markdown","source_id":"SRC-2026-12-03-011"}
- **capture**: {"format":"markdown","source_id":"SRC-2026-12-03-010"}
- **capture**: {"format":"web","source_id":"SRC-2026-12-03-009","url":"https://raw.githubusercontent.com/tintinweb/pi-schedule-prompt/HEAD/README.md"}
- **capture**: {"format":"web","source_id":"SRC-2026-12-03-008","url":"https://raw.githubusercontent.com/yxlimo/pi-wake/HEAD/README.md"}
- **capture**: {"format":"web","source_id":"SRC-2026-12-03-007","url":"https://raw.githubusercontent.com/Fornace/pi-process-monitor/HEAD/README.md"}
- **capture**: {"format":"web","source_id":"SRC-2026-12-03-006","url":"https://raw.githubusercontent.com/Petyok/omp-monitors/HEAD/README.md"}
- **capture**: {"format":"web","source_id":"SRC-2026-12-03-005","url":"https://raw.githubusercontent.com/wakeshift/connectors/HEAD/README.md"}
- **capture**: {"format":"web","source_id":"SRC-2026-12-03-004","url":"https://raw.githubusercontent.com/mikekelly/pi-mcp-events/HEAD/README.md"}
- **capture**: {"format":"web","source_id":"SRC-2026-12-03-003","url":"https://raw.githubusercontent.com/bramburn/pi-loop/HEAD/README.md"}
- **capture**: {"format":"web","source_id":"SRC-2026-12-03-002","url":"https://raw.githubusercontent.com/subaud-tools/pi-extensions/HEAD/packages/channels.tools/README.md"}
- **capture**: {"format":"web","source_id":"SRC-2026-12-03-001","url":"https://raw.githubusercontent.com/xifan2333/pi-ghwebhook/HEAD/README.md"}
- **capture**: {"format":"web","source_id":"SRC-2026-12-03-001","url":"https://github.com/xifan2333/pi-ghwebhook"}
- **observe**: {"relevance":"high","slug":"obs-2026-12-03-60-loop-eventlooptask","title":"#60 设计定稿：事件 loop 是第三子类 EventLoopTask"}
- **retro**: {"category":"design","slug":"loop-guard-cannot-replace-event-trigger","title":"命令闸不能取代外部事件触发"}
- **observe**: {"relevance":"high","slug":"obs-2026-12-03-60-loop","title":"#60 候选形状：信号文件加目录监视武装已有 loop"}

## 2026-12-02

- **observe**: {"relevance":"medium","slug":"obs-2026-12-02-node-stdout-python-c-ruby","title":"Node 不缓冲 stdout，块缓冲只有 Python/C/Ruby 这类运行时"}
- **observe**: {"relevance":"high","slug":"obs-2026-12-02-generating-defaults-to-x-into-tool-descriptions-costs-more-t","title":"Generating \"Defaults to X\" into tool descriptions costs more than it saves"}
- **observe**: {"relevance":"high","slug":"obs-2026-12-02-pi-forwards-a-tool-parameter-s-schema-default-to-the-provide","title":"pi forwards a tool parameter's schema default to the provider unchanged"}

## 2026-12-01

- **observe**: {"relevance":"medium","slug":"obs-2026-12-01-pi-pretty-task-40-4-b25f512-shim","title":"pi-pretty-task #40 验收第 4 条被 b25f512 的重命名取代，不加 shim"}

## 2026-11-30

- **retro**: {"category":"uncategorized","slug":"uniform-test-timeouts-mean-the-os-helper-stalled","title":"Uniform 35 s test timeouts were a stalled taskkill, not a code regression"}
- **retro**: {"category":"uncategorized","slug":"windows-polite-taskkill-is-a-guaranteed-slow-failure","title":"Windows console trees refuse a polite taskkill after 12 to 41 seconds"}
- **retro**: {"category":"bugfix","slug":"empty-command-string-outranks-template","title":"空字符串 command 会压过 template 跑出假成功"}
- **retro**: {"category":"bugfix","slug":"taskkill-own-timeout-caused-tree-survived-flake","title":"测试抖动根因：taskkill 自身 5 秒超时"}
- **observe**: {"relevance":"medium","slug":"obs-2026-11-30-pi-pretty-task","title":"pi-pretty-task 全量测试在负载下抖动：进程树终止家族假失败"}
- **observe**: {"relevance":"high","slug":"obs-2026-11-30-adr-0028-wait-promptguidelines","title":"ADR-0028 描述消融：wait 规则三份副本收成 promptGuidelines 一份"}

## 2026-11-29

- **retro**: {"category":"uncategorized","slug":"pi-extension-not-loaded-diagnosis-load-check","title":"Diagnosing a pi extension that is installed but not loaded"}
- **retro**: {"category":"uncategorized","slug":"pi-tool-args-validation-and-session-record-visibility","title":"pi tool args: stray params reach execute; nested codemode calls miss the session record"}
- **observe**: {"relevance":"high","slug":"obs-2026-11-29-bg-wait-singular-id-removed-after-measuring-and-proving-pi-s","title":"bg_wait singular id removed after measuring and proving pi-schema passthrough"}

## 2026-11-28

- **observe**: {"relevance":"high","slug":"obs-2026-11-28-pi-plugin","title":"pi-plugin 六相链补入发版、四层配置与设置页的实测规则"}
- **retro**: {"category":"uncategorized","slug":"preview-settings-frame-from-real-readsettings","title":"pi-preview settings frame built from a real readSettings snapshot"}
- **retro**: {"category":"uncategorized","slug":"settings-view-env-warning-truncated-at-106","title":"pi-pretty-task settings view env warning truncated at 106 columns"}
- **retro**: {"category":"uncategorized","slug":"preview-pipeline-title-undefined-spread","title":"pi-preview writePage spread title:undefined over default"}
- **observe**: {"relevance":"high","slug":"obs-2026-11-28-adr-0029-four-layer-settings-in-pretty-task-json-and-tasks-s","title":"ADR-0029 four-layer settings in pretty-task.json and /tasks settings view"}
- **observe**: {"relevance":"high","slug":"obs-2026-11-28-pi-p-hangs-on-extension-spawned-children-not-mcp","title":"`pi -p` hangs on extension-spawned children, not MCP"}
- **retro**: {"category":"architecture","slug":"tool-choice-guidance-belongs-in-promptguidelines","title":"Tool-choice guidance ships as promptGuidelines, not config"}
- **observe**: {"relevance":"medium","slug":"obs-2026-11-28-pi-p-does-not-exit-probe-loops-need-timeout","title":"`pi -p` does not exit; probe loops need timeout"}
- **observe**: {"relevance":"high","slug":"obs-2026-11-28-full-test-suite-flakes-at-6-workers-green-at-2","title":"Full test suite flakes at 6 workers, green at 2"}

## 2026-11-27

- **retro**: {"category":"architecture","slug":"filtering-guards-silently-shrink-their-own-scope","title":"靠正则筛项的守卫会悄悄缩小自己的检查范围"}
- **retro**: {"category":"bugfix","slug":"css-inside-a-js-template-literal-has-no-syntax-check","title":"模板字面量里的 CSS 没有语法检查，坏了只出一个丑图"}
- **observe**: {"relevance":"high","slug":"obs-2026-11-27-footer-handleinput","title":"footer 打印字形、handleInput 收的是终端序列：按键测试必须翻译"}
- **retro**: {"category":"docs","slug":"adr-dated-status-and-index-guard","title":"An undated ADR cannot be checked for staleness"}
- **retro**: {"category":"debugging","slug":"session-record-not-source-is-the-evidence","title":"What the model saw is in the session record, not the source"}
- **retro**: {"category":"tooling","slug":"preview-rerun-shifts-untouched-images","title":"A full preview re-render rewrites images nothing changed"}
- **observe**: {"relevance":"high","slug":"obs-2026-11-27-","title":"改道卡必须是会话条目而非自定义消息"}
- **observe**: {"relevance":"high","slug":"obs-2026-11-27-pi-pretty-task","title":"pi-pretty-task：改道通知带触发器，静默分支以负断言固化"}

## 2026-11-26

- **retro**: {"category":"architecture","slug":"pi-matt-implement-flow-script-gotchas","title":"pi-matt-implement-flow 脚本层的七个坑（自己重写时的清单）"}

## 2026-11-25

- **retro**: {"category":"tooling","slug":"subagent-structured-verdict-path","title":"Subagent structured verdicts live in structured-output/output.json, not the artifact md"}
- **retro**: {"category":"bugfix","slug":"git-cat-file-full-sha-flake-multipack","title":"git cat-file -e rejects a valid full SHA in a multi-pack repo"}
- **retro**: {"category":"devops","slug":"matt-implement-gate-needs-node-modules","title":"A typed workflow gate returns null when its worktree lacks node_modules"}
- **retro**: {"category":"devops","slug":"matt-implement-sync-ticket-comments","title":"matt-implement sync reads merge SHA from a ticket's Comments section"}
- **observe**: {"relevance":"high","slug":"obs-2026-11-25-pi-auto-retry","title":"pi 扩展拿不到 auto_retry 事件，重试进度只能派生"}

## 2026-11-24

- **retro**: {"category":"ci","slug":"npm-trusted-publishing-oidc-not-token","title":"npm 发布改用 trusted publishing（OIDC），放弃绕 2FA 的长期 token"}
- **retro**: {"category":"testing","slug":"pi-pretty-task-full-suite-parallel-flake","title":"全量 integration 套件在 8 worker 下间歇超时，串行才是确定性证据"}
- **retro**: {"category":"pi-plugin","slug":"pi-extension-stale-instance-unhandled-rejection","title":"pi 扩展实例失效后的 sendMessage 抛出会杀死进程"}
- **observe**: {"relevance":"high","slug":"obs-2026-11-24-pi-lens-test-tsconfig","title":"pi-lens 告警清零：抑制语法与 test tsconfig 项目"}

## 2026-11-22

- **observe**: {"relevance":"medium","slug":"obs-2026-11-22-gif","title":"GIF 里\"看不见\"的新功能属于节奏问题"}

## 2026-11-21

- **retro**: {"category":"design","slug":"pi-pretty-task-preview-from-the-built-panel","title":"README 截图从 dist 里的真面板渲染，三处状态陷阱"}
- **observe**: {"relevance":"high","slug":"obs-2026-11-21-","title":"订阅模式不做「一行一触发」，订阅也不新开页签"}

## 2026-11-17

- **observe**: {"relevance":"medium","slug":"obs-2026-11-17-pi-plugin-skills-reference","title":"pi-plugin skills 增加 reference/ 深度层"}
- **observe**: {"relevance":"high","slug":"obs-2026-11-17-readme-key-list-is-test-guarded-against-panel-drift","title":"README key list is test-guarded against panel drift"}
- **observe**: {"relevance":"high","slug":"obs-2026-11-17-pi-dev-gallery-index-misses-pi-pretty-task-publish-event","title":"pi.dev gallery index misses pi-pretty-task publish event"}

## 2026-11-16

- **observe**: {"relevance":"medium","slug":"obs-2026-11-16-docs-reviews","title":"评审报告进 docs/reviews 并登记索引"}
- **observe**: {"relevance":"medium","slug":"obs-2026-11-16-skills-lint-skills-mjs","title":"skills 结构检查脚本 lint-skills.mjs"}
- **observe**: {"relevance":"high","slug":"obs-2026-11-16-biome-noimportcycles","title":"Biome noImportCycles 代替环依赖检查脚本"}
- **retro**: {"category":"architecture","slug":"pi-pretty-task-one-projection-and-formula","title":"一个形状一处投影，一个式子一处实现"}
- **retro**: {"category":"architecture","slug":"pi-pretty-task-side-index-to-field","title":"并行索引应当塌回记录上的一个字段"}
- **retro**: {"category":"architecture","slug":"pi-pretty-task-panel-intents-and-view","title":"面板：键盘说意图，渲染方拿只读视图"}
- **retro**: {"category":"architecture","slug":"pi-pretty-task-session-hub-required","title":"会话 hub 必须由入口注入，默认值会分裂写入权"}
- **observe**: {"relevance":"high","slug":"obs-2026-11-16-7","title":"面板项目 7 项架构重构完成"}
- **observe**: {"relevance":"high","slug":"obs-2026-11-16-pi-plugin-six-phase-skill-chain-created","title":"pi-plugin six-phase skill chain created"}
- **retro**: {"category":"bugfix","slug":"windows-ci-slow-fsync-record-write","title":"Windows CI: fsync per state write outran the record wait"}
- **observe**: {"relevance":"high","slug":"obs-2026-11-16-release-design-for-pi-pretty-task-1-0-0","title":"Release design for pi-pretty-task 1.0.0"}

## 2026-11-15

- **ensure\_page**: {"page_type":"synthesis","path":"syntheses/pi-pretty-task-交接v02-收尾状态","title":"pi-pretty-task 交接：v0.2 收尾状态"}
- **retro**: {"category":"devops","slug":"delete-remote-branch-via-gh-api","title":"删远端分支走 gh API，git push --delete 会被拦"}
- **retro**: {"category":"devops","slug":"pi-git-install-omits-dev-deps-so-ship-ts-entry","title":"pi 的 git 安装不带 devDeps，入口要写 .ts 而不是靠 prepare 构建"}
- **retro**: {"category":"bugfix","slug":"await-state-not-bytes-in-process-tests","title":"进程类测试要等状态，不要等字节"}
- **retro**: {"category":"devops","slug":"slow-suite-timings-not-workers","title":"慢测试先治写死的时长，再谈并行度"}
- **retro**: {"category":"bugfix","slug":"windows-taskkill-t-needs-force-for-console-node","title":"Windows 上 taskkill /T 不加 /F 停不下控制台 node"}

## 2026-11-14

- **observe**: {"relevance":"medium","slug":"obs-2026-11-14-loop-wake-backlog-storms-after-a-long-turn","title":"Loop wake backlog storms after a long turn"}
- **observe**: {"relevance":"high","slug":"obs-2026-11-14-kill-path-skipped-persist-and-notice-in-pi-pretty-task","title":"Kill path skipped persist and notice in pi-pretty-task"}

## 2026-11-13

- **ensure\_page**: {"page_type":"synthesis","path":"syntheses/pi-loop-源码调研","title":"pi-loop 源码调研"}
- **ensure\_page**: {"page_type":"synthesis","path":"syntheses/pi-background-tasks-源码调研","title":"pi-background-tasks 源码调研"}
- **ensure\_page**: {"page_type":"synthesis","path":"syntheses/pi-pretty-task-文档索引","title":"pi-pretty-task 文档索引"}
- **bootstrap**: {"mode":"personal","topic":"pi-pretty-task 插件开发（pi 扩展：后台任务 + 定时唤醒 LLM）"}
