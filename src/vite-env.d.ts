/// <reference types="vite/client" />
/// <reference types="@tauri-apps/api" />

declare module '*.sql?raw' {
  const content: string;
  export default content;
}

interface Window {
  __TAURI_INTERNALS__?: unknown;
  __TAURI__?: unknown;
  OmicronLab?: {
    Avro?: {
      Phonetic?: {
        parse: (input: string) => string;
      };
    };
  };
}
