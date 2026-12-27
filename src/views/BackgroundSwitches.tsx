import { useEffect, useState } from 'react';
import type { BackgroundSettings } from '../types/desktop';
import { tr } from '../i18n/lang';
import { SwitchLine } from '../ui/controls';

/** What goes on without a window. Only the desktop app has this. */
export function BackgroundSwitches() {
  const [settings, setSettings] = useState<BackgroundSettings | null>(null);
  useEffect(() => {
    void window.mutaboDesktop?.getBackgroundSettings().then(setSettings);
  }, []);
  if (!settings) return null;
  const change = (patch: Partial<BackgroundSettings>) => void window.mutaboDesktop!.updateBackgroundSettings(patch).then(setSettings);
  return (
    <div className="space-y-4">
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
    </div>
  );
}
