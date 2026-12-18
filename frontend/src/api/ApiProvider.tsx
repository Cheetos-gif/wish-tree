import { createContext, useContext } from 'react';
import type { ReactNode } from 'react';
import type { ApiClient } from './client';
import { prepareImage, type PreparePhoto } from './imagePrep';
import { xhrTransport, type Transport } from './upload';

interface ApiDeps {
  client: ApiClient;
  /** How photos reach S3. Tests pass a fake. */
  transport: Transport;
  /** How photos are prepared before upload. Tests pass a fake, because jsdom cannot decode. */
  prepare: PreparePhoto;
}

const ApiContext = createContext<ApiDeps | null>(null);

export function ApiProvider({
  client,
  transport = xhrTransport,
  prepare = prepareImage,
  children,
}: {
  client: ApiClient;
  transport?: Transport;
  prepare?: PreparePhoto;
  children: ReactNode;
}) {
  return (
    <ApiContext.Provider value={{ client, transport, prepare }}>{children}</ApiContext.Provider>
  );
}

function useDeps(): ApiDeps {
  const deps = useContext(ApiContext);
  if (!deps) throw new Error('useApi must be used inside ApiProvider');
  return deps;
}

export const useApi = (): ApiClient => useDeps().client;
export const useUploadTransport = (): Transport => useDeps().transport;
export const usePhotoPrep = (): PreparePhoto => useDeps().prepare;
