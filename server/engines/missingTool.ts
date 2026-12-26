import type { InstallableTool } from '../../shared/types.js';

const NAMES: Record<InstallableTool, string> = { ffmpeg: 'FFmpeg', '7zip': '7-Zip' };

/** The conversion needs a program this computer does not have, and Mutabo can install it. */
export class MissingToolError extends Error {
  public readonly statusCode = 424;
  constructor(public readonly tool: InstallableTool, broken = false) {
    super(
      broken
        ? `${NAMES[tool]} 打不开，可能已经损坏。到“设置”里的“转换用的组件”重新装一次就能用`
        : `这一步要用 ${NAMES[tool]}，这台电脑上还没有。到“设置”里的“转换用的组件”装上就能用`
    );
    this.name = 'MissingToolError';
  }
}
