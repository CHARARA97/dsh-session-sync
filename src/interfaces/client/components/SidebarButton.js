/**
 * 侧栏左下角的「会话同步」按钮：空闲时按 6s、运行中按 1.5s 轮询 ping，
 * 只为了显示「同步中…」与转圈；点击开关 shell.overlay 里的浮层。
 *
 * 这个槽位是「与设置并排的一行」，所以只能是一个内联胶囊（见 styles.js 的 .dcs-side）。
 */
import { h, useState, useEffect } from '../react.js';
import { jget } from '../api.js';
import { overlay, sidebarPref, useStore } from '../store.js';
import { SyncIcon } from './SyncIcon.js';

export function SidebarButton(props) {
  const { t } = props;
  const open = useStore(overlay);
  const visible = useStore(sidebarPref);
  const [running, setRunning] = useState(false);
  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const s = await jget('ping');
        if (!alive) return;
        setRunning(Boolean(s && s.running));
        if (s && typeof s.showSidebarButton === 'boolean') sidebarPref.set(s.showSidebarButton);
      } catch { /* ignore */ }
    };
    tick();
    const id = setInterval(tick, running ? 1500 : 6000);
    return () => { alive = false; clearInterval(id); };
  }, [running]);
  if (!visible) return null;
  const wide = props.wide !== false;
  return h('button', {
    className: wide ? 'dcs-side' : 'dcs-side compact',
    type: 'button',
    title: t('openPanel'),
    'aria-expanded': open ? 'true' : 'false',
    onClick: () => overlay.set(!open),
  },
  h('span', { className: 'dcs-side-icon' }, running ? h('span', { className: 'dcs-spin' }) : h(SyncIcon, null)),
  wide ? h('span', null, running ? t('running') : t('title')) : null);
}
