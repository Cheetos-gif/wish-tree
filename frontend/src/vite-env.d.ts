/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_AWS_REGION?: string;
  readonly VITE_API_URL?: string;
  readonly VITE_COGNITO_USER_POOL_ID?: string;
  readonly VITE_COGNITO_CLIENT_ID?: string;
  readonly VITE_CDN_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

/** True only under `vite serve --mode offline` (the local Compose stack). False in every build. */
declare const __LOCAL_DEV__: boolean;
/** The local web origin, for example http://localhost:5173. Empty outside offline mode. */
declare const __LOCAL_WEB_ORIGIN__: string;
/** The local S3 address the browser uses, for example http://localhost:8333. Empty outside offline mode. */
declare const __LOCAL_S3_PUBLIC_ENDPOINT__: string;
