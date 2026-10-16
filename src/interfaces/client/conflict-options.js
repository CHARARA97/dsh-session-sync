/**
 * 冲突裁决选项的**单一事实来源**。
 *
 * 卡片上的分段控件和「一键全部设为」共用 optionsFor()，避免两边逻辑漂移。
 *
 * 定义顺序是刻意摆正的：DELETE_OPTIONS 必须早于 optionsFor。
 * 旧 bundle 里 optionsFor 在被定义之前就引用了后文才 `const` 初始化的
 * DELETE_OPTIONS，只因为「它只在渲染期被调用」才侥幸没炸（TDZ 陷阱）。
 * 这里不再依赖调用时机。
 */

/** 会话相对本机 / 远端的四种状态 → 界面说法 */
export const STATE_LABEL = { same: '一致', differs: '与远端不同', 'remote-only': '仅远端', 'local-only': '仅本机' };

/** 待裁决原因的文案（与宿主端 holdReasonText 保持一致的说法） */
export const REASON_LABEL = {
  'divergent-session-history': '会话双方均有新增内容，无法拼接',
  'header-mismatch': '会话表头不一致',
  unreadable: '会话日志无法解析',
  'corrupt-session-log': '会话日志已损坏（seq 不连续或重复）',
  'text-overlap': '文件双方修改同一位置',
  'binary-both-changed': '二进制文件双方均已修改',
  'no-common-base': '无共同历史，无法判定改动来源',
  'delete-local': '本机已删除，远端未修改',
  'remote-deleted': '远端已删除，本机未修改',
  'delete-modify': '本机已删除，远端已修改',
  'modify-delete': '远端已删除，本机已修改',
};

/** 删除类冲突（不能用「保留本机 / 采用远端 / 两边都留」三选一解决） */
export const DELETE_REASONS = ['delete-local', 'remote-deleted', 'delete-modify', 'modify-delete'];

export function isDeleteReason(r) {
  return DELETE_REASONS.includes(r);
}

/** 内容类冲突的三选一 */
export const CONTENT_OPTIONS = [
  { value: 'local', label: '保留本机' },
  { value: 'remote', label: '采用远端' },
  { value: 'both', label: '两边都留' },
];

/**
 * 删除类的两种选择在不同状态下含义完全不同，所以每个原因给一组自己的说法，
 * 免得「删除 / 保留」在不同场景里被理解成不同的事。
 * （定义在 optionsFor 之前 —— 见文件头。）
 */
export const DELETE_OPTIONS = {
  'delete-local': [{ value: 'delete', label: '同步删除到远端' }, { value: 'keep', label: '仅本机删除' }],
  'delete-modify': [{ value: 'delete', label: '保留删除' }, { value: 'keep', label: '采用远端版本' }],
  'modify-delete': [{ value: 'delete', label: '接受删除' }, { value: 'keep', label: '保留本机版本' }],
  'remote-deleted': [{ value: 'delete', label: '本机同时删除' }, { value: 'keep', label: '本机保留' }],
};

/** 「一键全部设为」按钮上的统称（删除类的具体含义随冲突状态而定，卡片上会给出各自说法） */
export const BULK_LABEL = { local: '保留本机', remote: '采用远端', both: '两边都留', delete: '删除', keep: '保留' };

/** 某个冲突可选的裁决 */
export function optionsFor(conflict) {
  return isDeleteReason(conflict.reason)
    ? DELETE_OPTIONS[conflict.reason] || [{ value: 'delete', label: '删除' }, { value: 'keep', label: '保留' }]
    : CONTENT_OPTIONS;
}
