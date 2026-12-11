import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App.jsx';
import AppBoundary from './components/AppBoundary';

createRoot(document.getElementById('root')).render(
  <AppBoundary>
    <StrictMode>
      <App />
    </StrictMode>
  </AppBoundary>
);
