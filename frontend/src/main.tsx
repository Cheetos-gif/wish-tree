import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import '@fontsource-variable/inter';
import '@fontsource-variable/fraunces';
import '@fontsource-variable/noto-sans-devanagari';
import '@fontsource/kalam/400.css';
import '@fontsource/kalam/700.css';
import '@fontsource/courier-prime/700.css';
import './i18n';
import './index.css';
import App from './App';
import { ApiProvider } from './api/ApiProvider';
import { createApiClient } from './api/client';
import { AuthProvider } from './auth/AuthProvider';
import { createLazyCognitoAuth } from './auth/lazyCognito';
import { unconfiguredAuth } from './auth/unconfigured';
import { config } from './config';
import { createQueryClient } from './lib/queryClient';
import { captureInstallPrompt } from './pwa/install';
import { registerServiceWorker, whenFirstScreenSettled } from './pwa/register';

import type { AuthService } from './auth/types';

// Before React mounts: the browser fires its install event early, and only once.
captureInstallPrompt();

async function bootstrap() {
  let auth: AuthService;
  let onUnauthorized: (() => void) | undefined;
  if (__LOCAL_DEV__) {
    // Offline dev server only: the fixture sign-in. Builds drop this branch and the module.
    const { createLocalAuth } = await import('./auth/local');
    const local = createLocalAuth();
    auth = local;
    onUnauthorized = () => local.invalidate();
  } else {
    auth = config.userPoolId && config.clientId ? createLazyCognitoAuth() : unconfiguredAuth;
  }
  const api = createApiClient({
    baseUrl: config.apiUrl,
    getToken: async () => (await auth.getSession())?.idToken,
    onUnauthorized,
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

  if (import.meta.env.PROD || __SW_IN_DEV__) {
    whenFirstScreenSettled(() => registerServiceWorker(), {
      now: () => queryClient.isFetching() > 0,
      subscribe: (onChange) => queryClient.getQueryCache().subscribe(onChange),
    });
  }
}

void bootstrap();
