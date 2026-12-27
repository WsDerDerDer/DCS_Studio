import { Component, type ErrorInfo, type ReactNode } from "react";
import { Button } from "../design-system/components";

export interface ErrorBoundaryProps {
  children: ReactNode;
  fallbackTitle?: string;
  fallbackDescription?: string;
  onReset?: () => void;
  onError?: (error: Error, errorInfo: ErrorInfo) => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

export class ErrorBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  public state: ErrorBoundaryState = {
    hasError: false,
  };

  public static getDerivedStateFromError(_error: Error): ErrorBoundaryState {
    return { hasError: true };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    this.props.onError?.(error, errorInfo);
  }

  private handleReloadView = (): void => {
    this.setState({ hasError: false });
    this.props.onReset?.();
  };

  private handleRefreshApp = (): void => {
    window.location.reload();
  };

  public render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const title = this.props.fallbackTitle ?? "当前页面遇到意外问题";
    const description =
      this.props.fallbackDescription ??
      "刚才的操作未能正常完成，你的已保存文稿不会受到影响。你可以尝试重新加载当前视图，或刷新整个应用。";

    return (
      <div className="dcs-error-boundary" role="alert">
        <div className="dcs-error-boundary__card">
          <div className="dcs-error-boundary__icon" aria-hidden="true">
            !
          </div>
          <h2 className="dcs-error-boundary__title">{title}</h2>
          <p className="dcs-error-boundary__desc">{description}</p>
          <div className="dcs-error-boundary__actions">
            <Button variant="primary" onClick={this.handleReloadView}>
              重新加载当前视图
            </Button>
            <Button variant="secondary" onClick={this.handleRefreshApp}>
              刷新应用
            </Button>
          </div>
        </div>
      </div>
    );
  }
}
