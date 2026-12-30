import React from 'react';

type StartupErrorBoundaryState = {
  hasError: boolean;
};

export class StartupErrorBoundary extends React.Component<
  React.PropsWithChildren,
  StartupErrorBoundaryState
> {
  state: StartupErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): StartupErrorBoundaryState {
    return { hasError: true };
  }

  componentDidMount() {
    document.getElementById('tejarty-boot-fallback')?.remove();
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    // Keep diagnostics in the browser console without exposing internal details
    // or server data in the customer-facing recovery screen.
    console.error('[TEJARTY UI Startup Error]', error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <main
          dir="rtl"
          style={{
            minHeight: '100vh',
            display: 'grid',
            placeItems: 'center',
            padding: 24,
            background: '#f4f6fb',
            color: '#14213d',
            fontFamily: 'system-ui, sans-serif',
            textAlign: 'center',
          }}
        >
          <section
            style={{
              width: 'min(100%, 420px)',
              padding: 28,
              border: '1px solid #dce3ef',
              borderRadius: 18,
              background: '#fff',
              boxShadow: '0 12px 36px rgba(15,35,75,.08)',
            }}
          >
            <h1 style={{ margin: '0 0 12px', fontSize: 20, fontWeight: 800 }}>
              تعذر تشغيل واجهة تجارتي ستور
            </h1>
            <p style={{ margin: '0 0 20px', color: '#64748b', lineHeight: 1.8 }}>
              حدث خطأ أثناء تجهيز الشاشة. أعد تحميل الصفحة، وإذا تكرر الخطأ فسيحتاج سجل المتصفح إلى المراجعة.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              style={{
                padding: '11px 20px',
                border: 0,
                borderRadius: 10,
                background: '#10295d',
                color: '#fff',
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              إعادة تحميل الصفحة
            </button>
          </section>
        </main>
      );
    }

    return this.props.children;
  }
}
