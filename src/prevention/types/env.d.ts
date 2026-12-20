interface ImportMetaEnv {
  /** Base URL of the future FastAPI backend, e.g. http://localhost:8000 */
  readonly VITE_OPSPILOT_API_URL?: string;
  /** "mock" (default) or "http". */
  readonly VITE_PREVENTION_PROVIDER?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}
