/**
 * 面板样式。
 *
 * 刻意对齐宿主自己的控件实现（dsh-client-ui-primitives 的 Button / SegmentedControl /
 * Checkbox / Input / settings-form fields）：同一套 radius / elevation / focus-ring 令牌
 * 与尺寸，明暗主题都跟着宿主走。
 *
 * 两处反复踩过的坑，改动前先看 tests/client/render.test.mjs 里的源码断言：
 *  - .dcs-grid 必须用 minmax(0,1fr)：裸 1fr 的最小尺寸是 auto，长内容会撑破轨道；
 *  - --dsw-alias-brand-primary 是填充色，它上面的文字必须用
 *    --dsw-alias-label-primary-foreground。
 */
export const CSS = `
.dcs-root{display:flex;flex-direction:column;gap:14px;font-size:13px;line-height:1.6;
  color:var(--dsw-alias-label-primary);overflow-wrap:anywhere}
.dcs-root *{box-sizing:border-box}

.dcs-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.dcs-h{font-size:15px;font-weight:600;line-height:1.4}

.dcs-card{background:var(--dsw-alias-bg-layer-2);border:0.5px solid var(--dsw-alias-border-l2);
  border-radius:var(--dsw-radius-md);padding:12px 14px}

.dcs-sec{display:flex;flex-direction:column;gap:6px}
.dcs-lab{font-size:13px;font-weight:500;line-height:1.5;color:var(--dsw-alias-label-primary)}
.dcs-note{font-size:12px;line-height:1.6;color:var(--dsw-alias-label-secondary)}
.dcs-warn{font-size:12px;line-height:1.6;color:var(--dsw-alias-state-warn-label,var(--dsw-alias-state-warn-primary))}
.dcs-err{font-size:12px;line-height:1.6;color:var(--dsw-alias-state-error-primary)}
.dcs-ok{font-size:12px;line-height:1.6;color:var(--dsw-alias-state-success-primary)}

/* Button：尺寸与变体照抄 primitives/Button.module.css，只换了类名前缀 */
.dcs-btn{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;gap:4px;
  height:28px;padding:0 10px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;
  color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:18px;cursor:pointer;white-space:nowrap}
.dcs-btn:disabled{cursor:not-allowed;opacity:.4}
.dcs-btn:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
.dcs-btn-ghost:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.dcs-btn-ghost:active:not(:disabled){background:var(--dsw-alias-interactive-bg-active)}
.dcs-btn-outline{border:0.5px solid var(--dsw-alias-border-l3)}
.dcs-btn-outline:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.dcs-btn-primary{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground)}
.dcs-btn-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover)}
/* 宿主 Button 的 md 尺寸，用于页面里的主操作 */
.dcs-btn-md{height:36px;padding:0 14px;font-size:14px;line-height:22px;border-radius:var(--dsw-radius-md)}
.dcs-btn-danger{color:var(--dsw-alias-state-error-primary)}
.dcs-btn-danger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger)}

.dcs-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dcs-spread{flex:1;min-width:0}

/* SegmentedControl：轨道 + 指示块，照抄 primitives/SegmentedControl.module.css */
.dcs-seg{position:relative;display:inline-grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:2px;padding:4px;
  border-radius:var(--dsw-radius-md);background:var(--dsw-alias-interactive-bg-hover);width:fit-content;max-width:100%}
.dcs-seg-ind{position:absolute;top:4px;left:4px;height:calc(100% - 8px);
  width:calc((100% - 8px - 2px * (var(--dcs-n) - 1)) / var(--dcs-n));
  border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);
  box-shadow:var(--dsw-elevation-soft);pointer-events:none;
  transform:translateX(calc(var(--dcs-i) * (100% + 2px)));transition:transform 160ms ease}
.dcs-seg>button{position:relative;z-index:1;height:28px;padding:0 16px;border:0;border-radius:var(--dsw-radius-sm);
  background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;line-height:20px;
  font-weight:500;white-space:nowrap;cursor:pointer;transition:color 120ms ease}
.dcs-seg>button:hover:not(:disabled),.dcs-seg>button[data-on="1"]{color:var(--dsw-alias-label-primary)}
.dcs-seg>button:disabled{cursor:default;opacity:.4}
.dcs-seg>button:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
@media (prefers-reduced-motion: reduce){.dcs-seg-ind,.dcs-seg>button{transition:none}}

/* Checkbox：照抄 primitives/Checkbox.module.css */
.dcs-check{display:inline-flex;align-items:center;gap:6px;font-size:13px;line-height:20px;
  color:var(--dsw-alias-label-primary);cursor:pointer}
.dcs-check input{flex:0 0 auto;width:16px;height:16px;margin:0;accent-color:var(--dsw-alias-brand-primary);cursor:inherit}
.dcs-check input:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.dcs-check:has(input:disabled){cursor:default;opacity:.5}

/* Input：照抄 settings-form/fields.module.css 的 .input */
.dcs-in{width:100%;height:34px;padding:0 12px;border:0.5px solid var(--dsw-alias-border-l4);
  border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-3);font:inherit;font-size:13px;
  line-height:1.5;color:var(--dsw-alias-label-primary)}
.dcs-in::placeholder{color:var(--dsw-alias-label-dimmed)}
.dcs-in:focus-visible{outline:none;border-color:var(--dsw-alias-state-business-primary)}

.dcs-list{border:0.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);
  background:var(--dsw-alias-bg-layer-3);max-height:220px;overflow:auto}
.dcs-item{display:flex;align-items:flex-start;gap:8px;padding:8px 10px;cursor:pointer;
  border-top:0.5px solid var(--dsw-alias-border-l1)}
.dcs-item:first-child{border-top:0}
.dcs-item[data-static="1"]{cursor:default}
.dcs-item:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dcs-item[data-on="1"]{background:var(--dsw-alias-interactive-bg-active)}
/* 已归档行置灰：与 DSH 侧边栏一致，提示"它平时不在侧栏里" */
.dcs-item[data-archived="1"] .dcs-t1,.dcs-item[data-archived="1"] .dcs-t2{opacity:.55}
.dcs-item input[type=radio],.dcs-item input[type=checkbox]{margin-top:2px;flex:0 0 auto;width:16px;height:16px;accent-color:var(--dsw-alias-brand-primary)}
.dcs-txt{flex:1;min-width:0}
.dcs-t1{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-primary)}
.dcs-t2{font-size:11.5px;line-height:1.5;color:var(--dsw-alias-label-secondary);overflow:hidden;
  text-overflow:ellipsis;white-space:nowrap;margin-top:1px}

/* Pill：照抄 primitives/Pill.module.css */
.dcs-pill{display:inline-flex;align-items:center;height:20px;padding:0 8px;border-radius:999px;font-size:11px;
  line-height:18px;white-space:nowrap;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2)}
.dcs-pill.is-same{color:var(--dsw-alias-state-success-primary);background:var(--dsw-alias-state-success-tertiary)}
.dcs-pill.is-differs{color:var(--dsw-alias-state-warn-label,var(--dsw-alias-state-warn-primary));background:var(--dsw-alias-state-warn-tertiary)}
.dcs-pill.is-remote-only{color:var(--dsw-alias-state-business-primary);background:var(--dsw-alias-state-business-tertiary)}
.dcs-pill.is-local-only{color:var(--dsw-alias-label-tertiary);background:var(--dsw-alias-bg-layer-2)}

.dcs-kv{display:grid;grid-template-columns:auto 1fr;gap:3px 12px;margin:0;font-size:12.5px}
.dcs-kv dt{color:var(--dsw-alias-label-secondary);white-space:nowrap}
.dcs-kv dd{margin:0;min-width:0;overflow-wrap:anywhere;color:var(--dsw-alias-label-primary)}

.dcs-log{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px;line-height:1.65;
  background:var(--dsw-alias-markdown-code-block);border-radius:var(--dsw-radius-md);padding:10px 12px;
  max-height:240px;overflow:auto;white-space:pre-wrap;word-break:break-all;color:var(--dsw-alias-label-primary)}
.dcs-log .l-warn{color:var(--dsw-alias-state-warn-label,var(--dsw-alias-state-warn-primary))}
.dcs-log .l-error{color:var(--dsw-alias-state-error-primary)}
.dcs-log .l-done{color:var(--dsw-alias-state-success-primary)}
.dcs-log .l-step{color:var(--dsw-alias-state-business-primary);font-weight:600}
.dcs-log .t{color:var(--dsw-alias-label-tertiary);margin-right:6px}

/* 传输进度条：日志只留 100% 行，这里负责「还在动」的证据 */
.dcs-transfer{display:flex;flex-direction:column;gap:4px;padding:8px 10px;border-radius:var(--dsw-radius-sm);
  background:var(--dsw-alias-markdown-code-block);font-size:11.5px}
.dcs-transfer-row{display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap}
.dcs-transfer-phase{font-weight:600;color:var(--dsw-alias-label-primary)}
.dcs-transfer-detail{color:var(--dsw-alias-label-secondary);
  font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px}
.dcs-transfer-track{height:6px;border-radius:999px;background:var(--dsw-alias-border-l2);overflow:hidden}
.dcs-transfer-fill{height:100%;background:var(--dsw-alias-state-business-primary);transition:width .3s}
.dcs-transfer-idle,.dcs-transfer-wait{font-size:11.5px;color:var(--dsw-alias-label-secondary)}

.dcs-cf{border-top:0.5px solid var(--dsw-alias-border-l2);padding-top:10px;margin-top:10px}
.dcs-cf:first-of-type{border-top:0;padding-top:0;margin-top:0}
.dcs-cf-h{font-size:13px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dcs-pre{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;line-height:1.6;
  white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;max-height:150px;overflow-y:auto;
  overflow-x:hidden;background:var(--dsw-alias-markdown-code-block);
  border-radius:var(--dsw-radius-sm);padding:8px;margin:4px 0 0;color:var(--dsw-alias-label-secondary)}
/* 必须写 minmax(0,1fr)：裸 1fr 的最小尺寸是 auto，内容一长（长路径、连排英文、
   无空格的 JSON）轨道就会被撑破容器，而且两列宽度还会不一致。
   再让子项 min-width:0，否则它同样拒绝收缩。 */
.dcs-grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:10px}
.dcs-grid>*{min-width:0}
@media (max-width:600px){.dcs-grid{grid-template-columns:minmax(0,1fr)}}

.dcs-spin{display:inline-block;width:12px;height:12px;border:2px solid var(--dsw-alias-border-l3);
  border-top-color:var(--dsw-alias-label-primary);border-radius:50%;animation:dcs-rot .8s linear infinite}
@keyframes dcs-rot{to{transform:rotate(360deg)}}

/* 浮层用 bg-layer-1（宿主定义的「主要抬升表面」），配软投影。
   shell.overlay 这一层本身是 pointer-events:none 的穿透层，条目必须自己开回来，
   否则面板点不动、点击会落到下面的应用上。 */
.dcs-overlay{position:fixed;left:12px;bottom:60px;width:460px;max-width:calc(100vw - 24px);min-width:0;max-height:78vh;
  overflow:auto;z-index:60;pointer-events:auto;padding:16px;background:var(--dsw-alias-bg-layer-1);
  border:0.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg);
  box-shadow:var(--dsw-elevation-soft),0 12px 32px #00000040}

/* 侧栏底部按钮：这个槽位是「与设置并排的一行」，所以只能是一个内联胶囊，
   不能用 width:100%（会挤压「设置」）。 */
.dcs-side{display:inline-flex;align-items:center;gap:6px;flex:none;box-sizing:border-box;height:28px;
  padding:0 10px;border:0.5px solid var(--dsw-alias-border-l4);border-radius:14px;background:transparent;
  color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:20px;cursor:pointer;white-space:nowrap}
.dcs-side:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dcs-side:active{background:var(--dsw-alias-interactive-bg-active)}
.dcs-side:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.dcs-side-icon{display:inline-flex;width:14px;height:14px;align-items:center;justify-content:center;flex:0 0 auto}
.dcs-side.compact{justify-content:center;padding:0;width:28px}
`;
