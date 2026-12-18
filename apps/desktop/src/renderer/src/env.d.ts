/// <reference types="vite/client" />

import type { FreetokenAPI } from '@shared/api';

declare global {
  interface Window {
    freetoken: FreetokenAPI;
  }
}

export {};
