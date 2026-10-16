/**
 * ReporterPort —— 过程可见性。
 *
 * 实现：[src/adapters/reporter/index.js](../adapters/reporter/index.js)（由旧 `lib/progress.js` 迁移）。
 * 同一份 Run 既服务 `/api/progress` 的轮询，也服务同步等待的 agent 工具：
 * 浏览器按 `since(n)` 增量拉取，所以过程是流式可见的，而不是结束后一句话。
 *
 * @typedef {{n:number, t:number, level:'info'|'done'|'warn'|'error'|'step',
 *            stage:string, text:string, extra?:object}} ProgressEntry
 *
 * @typedef {object} ProgressLogPort
 * @property {number} next
 * @property {(level:string, stage:string, text:string, extra?:object) => ProgressEntry} push
 * @property {(stage:string, text:string, extra?:object) => ProgressEntry} info
 * @property {(stage:string, text:string, extra?:object) => ProgressEntry} step
 * @property {(stage:string, text:string, extra?:object) => ProgressEntry} warn
 * @property {(stage:string, text:string, extra?:object) => ProgressEntry} error
 * @property {(stage:string, text:string, extra?:object) => ProgressEntry} done
 * @property {(n:number) => ProgressEntry[]} since
 * @property {() => ProgressEntry|null} last
 * @property {() => ProgressEntry[]} all
 *
 * @typedef {object} RunPort
 * @property {string} runId
 * @property {'push'|'pull'|'resolve'} direction
 * @property {string} scope
 * @property {string} reason
 * @property {number} startedAt
 * @property {number} finishedAt
 * @property {boolean} running
 * @property {object|null} result
 * @property {string|null} error
 * @property {ProgressLogPort} progress
 * @property {() => object} summary
 *
 * @typedef {object} ReporterPort
 * @property {() => ProgressLogPort} createLog            默认环形上限 4000
 * @property {(init:{runId:string, direction:string, scope:string, reason?:string}) => RunPort} createRun
 */

/** 端口必须实现的方法名；由 tests/unit/ports.test.mjs 断言。 */
export const REPORTER_PORT_METHODS = ['createLog', 'createRun'];

export {};
