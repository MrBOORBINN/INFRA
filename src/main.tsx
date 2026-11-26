import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import ErrorBoundary from './components/ErrorBoundary.tsx';
import './index.css';

if (typeof window !== 'undefined') {
  window.addEventListener('error', (event) => {
    console.error('[Root Error]', event.message, event.error || event);
  });
  window.addEventListener('unhandledrejection', (event) => {
    const reasonMsg = String((event.reason && (event.reason.message || event.reason)) || '');
    if (reasonMsg.includes('WebSocket closed without opened')) {
      event.preventDefault();
      return;
    }
    console.error('[Root UnhandledRejection]', event.reason);
  });
}

const rootElement = document.getElementById('root');
if (!rootElement) {
  console.error('[Root Init] #root element not found in DOM');
} else {
  createRoot(rootElement).render(
    <StrictMode>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </StrictMode>,
  );
}
