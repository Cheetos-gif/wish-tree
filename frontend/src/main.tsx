import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import '@fontsource-variable/inter';
import '@fontsource-variable/fraunces';
import '@fontsource-variable/noto-sans-devanagari';
import '@fontsource/caveat/600.css';
import './i18n';
import './index.css';
import App from './App';
import { ApiProvider } from './api/ApiProvider';
import { createApiClient } from './api/client';
import { AuthProvider } from './auth/AuthProvider';
import { createCognitoAuth } from './auth/cognito';
import { unconfiguredAuth } from './auth/unconfigured';
import { config } from './config';
import { createQueryClient } from './lib/queryClient';

const auth = config.userPoolId && config.clientId ? createCognitoAuth() : unconfiguredAuth;
const api = createApiClient({
  baseUrl: config.apiUrl,
  getToken: async () => (await auth.getSession())?.idToken,
});
const queryClient = createQueryClient();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ApiProvider client={api}>
        <AuthProvider service={auth}>
          <BrowserRouter>
            <App />
          </BrowserRouter>
        </AuthProvider>
      </ApiProvider>
    </QueryClientProvider>
  </StrictMode>,
);
