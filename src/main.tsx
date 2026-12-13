import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { initProjectFiles } from './app/projectFiles';
import './styles.css';

initProjectFiles();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
