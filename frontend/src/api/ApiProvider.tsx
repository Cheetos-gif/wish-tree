import { createContext, useContext } from 'react';
import type { ReactNode } from 'react';
import type { ApiClient } from './client';
import { xhrTransport, type Transport } from './upload';

interface ApiDeps {
  client: ApiClient;
  /** How photos reach S3. Tests pass a fake. */
  transport: Transport;
}

const ApiContext = createContext<ApiDeps | null>(null);

export function ApiProvider({
  client,
  transport = xhrTransport,
  children,
}: {
  client: ApiClient;
  transport?: Transport;
  children: ReactNode;
}) {
  return <ApiContext.Provider value={{ client, transport }}>{children}</ApiContext.Provider>;
}

function useDeps(): ApiDeps {
  const deps = useContext(ApiContext);
  if (!deps) throw new Error('useApi must be used inside ApiProvider');
  return deps;
}

export const useApi = (): ApiClient => useDeps().client;
export const useUploadTransport = (): Transport => useDeps().transport;
