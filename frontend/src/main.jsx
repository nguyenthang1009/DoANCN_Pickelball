import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { AuthProvider } from './lib/auth';
import { FeedbackProvider } from './lib/feedback';
import { SiteProvider } from './lib/site';
import App from './App';
import './index.css';
import { installGlassHover } from './lib/glass';
import './lib/i18n';
import LangRoot from './components/LangRoot';

installGlassHover();

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter>
      <AuthProvider>
        <FeedbackProvider>
          <SiteProvider>
            <LangRoot><App /></LangRoot>
          </SiteProvider>
        </FeedbackProvider>
      </AuthProvider>
    </BrowserRouter>
  </StrictMode>,
);
