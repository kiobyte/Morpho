import { useEffect, useState } from 'react';
import type { BackgroundSettings } from '../types/desktop';
import { tr } from '../i18n/lang';
import { SwitchLine } from '../ui/controls';

/** What goes on without a window, and with `menu` also what File Explorer shows. Only the desktop app has this. */
export function BackgroundSwitches({ menu }: { menu?: boolean }) {
  const [settings, setSettings] = useState<BackgroundSettings | null>(null);
  const [failed, setFailed] = useState(false);
  const read = () => { void window.mutaboDesktop?.getBackgroundSettings().then(setSettings, () => setFailed(true)); };
  useEffect(() => {
    read();
  }, []);
  const error = failed && <p role="alert" className="text-warn">{tr('未能应用或读取系统设置，请检查权限再重试。', 'Could not apply or read the system setting. Check permissions and try again.')}</p>;
  if (!settings) return error ? <div>{error}<button type="button" onClick={() => { setFailed(false); read(); }}>{tr('重试', 'Retry')}</button></div> : null;
  const change = (patch: Partial<BackgroundSettings>) => {
    setFailed(false);
    void window.mutaboDesktop!.updateBackgroundSettings(patch).then(setSettings, () => { setFailed(true); read(); });
  };
  return (
    <div className="space-y-4">
      {error}
      <SwitchLine
        label={tr('关掉窗口后留在后台', 'Stay in the background after the window is closed')}
        hint={tr('缩到任务栏右下角的托盘里，监控和快转盘照常可用', 'In the tray, where watched folders and the quick wheel keep working')}
        checked={settings.keepWatching}
        onChange={(keepWatching) => change({ keepWatching })}
      />
      {settings.canOpenAtLogin && (
        <SwitchLine
          label={tr('开机后自动开始', 'Start when you log in')}
          hint={
            settings.loginLocked
              ? tr('这是在 Windows 里设定的，要到“设置 > 应用 > 启动”里改', 'This was set in Windows. Change it under Settings > Apps > Startup')
              : tr('不弹出窗口', 'Without showing a window')
          }
          checked={settings.openAtLogin}
          disabled={settings.loginLocked}
          onChange={(openAtLogin) => change({ openAtLogin })}
        />
      )}
      {menu && settings.explorerMenu !== undefined && (
        <SwitchLine
          label={tr('文件的右键菜单里有“用 Mutabo 转换”', '"Convert with Mutabo" in the menu of files')}
          hint={tr('商店版只接收选中的受支持文件，其他文件不会发送给应用。', 'The Store version sends only supported files from the selection to Mutabo.')}
          checked={settings.explorerMenu}
          onChange={(explorerMenu) => change({ explorerMenu })}
        />
      )}
    </div>
  );
}
