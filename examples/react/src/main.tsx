import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { DbxProvider } from '@dbx-widgets/react';
import { App } from './App.js';
import './app.css';

const endpoint = import.meta.env.VITE_DBX_ENDPOINT || '/api/dbx';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <DbxProvider endpoint={endpoint}>
      <App />
    </DbxProvider>
  </StrictMode>,
);
