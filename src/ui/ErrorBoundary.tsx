import { Component, type ReactNode } from 'react';
import { tr } from '../i18n/lang';

/** A mistake in one page must not leave the window blank. */
export class ErrorBoundary extends Component<{ children: ReactNode; resetKey?: string }, { error: Error | null }> {
  override state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  override componentDidUpdate(before: { resetKey?: string }) {
    if (this.state.error && before.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  override render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <section role="alert" className="panel relative z-10 mx-3 grid h-[calc(100%-12px)] place-items-center p-8">
        <div className="max-w-[60ch]">
          <h1 className="title">{tr('这一页出错了', 'This page ran into a problem')}</h1>
          <p className="mt-2 text-soft">{tr('文件和已经完成的转换都还在。可以重试，或者换到别的页面。', 'Your files and finished conversions are safe. Try again, or go to another page.')}</p>
          <p className="copyable mt-4 rounded-xl bg-well p-3 font-mono text-[13px]">{error.message}</p>
          <div className="mt-6 flex gap-2">
            <button type="button" className="btn btn-main" onClick={() => this.setState({ error: null })}>
              {tr('重试', 'Try again')}
            </button>
            <button type="button" className="btn btn-plain" onClick={() => window.location.reload()}>
              {tr('重新载入窗口', 'Reload the window')}
            </button>
          </div>
        </div>
      </section>
    );
  }
}
