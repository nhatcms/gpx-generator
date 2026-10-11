// Trước mọi thứ khác: MapLibre phải biết worker ở đâu trước khi tạo bản đồ.
import './services/maplibre-setup';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { TooltipProvider } from './components/ui/tooltip';
import './styles/app.css';

const container = document.getElementById('root');
if (!container) throw new Error('Không tìm thấy phần tử #root.');

createRoot(container).render(
  <StrictMode>
    <ErrorBoundary>
      <TooltipProvider>
        <App />
      </TooltipProvider>
    </ErrorBoundary>
  </StrictMode>,
);
