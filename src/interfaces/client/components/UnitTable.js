/**
 * 逐单元状态表：每个会话 / 文件相对远端的差异，行内可忽略、可强制覆盖。
 *
 * 空态区分三种情况，别把它们混成一句话：
 *   - unitsError：接口坏了（形状不对 / 请求失败）—— 必须显式报错；
 *   - unitsReason：宿主端给的状态码；unitsReasonLabel 是它的人话版本（不再在客户端映射）；
 *   - 其余：确实都一致。
 * （tests/client/render.test.mjs 对这里的源码有契约断言。）
 */
import { h } from '../react.js';
import { Segmented } from './Segmented.js';

export function UnitTable({
  units, allUnits, unitsReason, unitsReasonLabel, unitsError,
  unitFilter, setUnitFilter, running, onToggleIgnore, onForce,
}) {
  return h('div', { className: 'dcs-sec' },
    h('div', { className: 'dcs-row' },
      h('div', { className: 'dcs-lab' }, '条目状态'),
      h('div', { className: 'dcs-spread' }),
      h(Segmented, {
        value: unitFilter,
        onChange: setUnitFilter,
        options: [
          { value: 'todo', label: '未同步' },
          { value: 'all', label: '全部' },
        ],
      })),
    units.length === 0
      ? h('div', { className: unitsError ? 'dcs-err' : 'dcs-note' },
        unitsError
          ? unitsError
          : allUnits.length
            ? '所有条目均与远端一致。'
            // 文案由宿主端下发（REPO_STATES 的 label），客户端不再自己维护映射；
            // 缺字段时退回原文，绝不把状态吞掉。
            : unitsReasonLabel || unitsReason || '所有条目均与远端一致。')
      : h('div', { className: 'dcs-list', style: { maxHeight: 220 } },
        units.map((u) => h('div', { key: u.path, className: 'dcs-item', 'data-static': '1' },
          h('div', { className: 'dcs-txt' },
            h('div', { className: 'dcs-t1' }, u.title || u.path.split('/').pop()),
            h('div', { className: 'dcs-t2', title: u.path }, `${u.stateLabel} · ${u.path}`)),
          u.sessionId ? h('button', {
            className: 'dcs-btn dcs-btn-outline',
            type: 'button',
            disabled: running,
            title: u.muted ? '取消忽略，重新纳入同步' : '忽略：不同步，远端保持不变',
            onClick: () => onToggleIgnore(u.sessionId),
          }, u.muted ? '取消忽略' : '忽略') : null,
          h('button', {
            className: 'dcs-btn dcs-btn-outline',
            type: 'button',
            disabled: running || u.state === 'A1',
            title: '无条件以远端版本覆盖本机',
            onClick: () => onForce(u, 'pull'),
          }, '用远端覆盖'),
          h('button', {
            className: 'dcs-btn dcs-btn-outline',
            type: 'button',
            disabled: running || u.state === 'A1',
            title: '无条件以本机版本覆盖远端',
            onClick: () => onForce(u, 'push'),
          }, '用本机覆盖'),
          h('span', { className: 'dcs-pill' + (u.needsDecision ? ' is-differs' : '') }, u.stateLabel)))),
    h('div', { className: 'dcs-note' },
      '被忽略的会话不参与同步，其落后状态不影响其他条目交付。'
      + '「用远端覆盖 / 用本机覆盖」跳过合并判断，无条件采用所选一侧。'));
}
