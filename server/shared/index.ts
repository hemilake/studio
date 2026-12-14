export { appendFilesInputTag, buildCodexInputItems, normalizeImageDescriptors } from './image-attachments.js';
export { createCompleteMessage, createNormalizedMessage } from './utils.js';
export type { AnyRecord, ProviderRuntimeContext, ProviderRuntimeWriter } from './types.js';

// Providers' Antigravity auth/model adapters consume the shared CLI contracts.
export type { IProviderAuth, IProviderModels } from './interfaces.js';
export type { ProviderAuthStatus, ProviderCurrentActiveModel, ProviderModelsDefinition } from './types.js';
export {
  buildDefaultProviderCurrentActiveModel,
  buildProviderCliEnv,
  resolveConfiguredCliExecutable,
  runProviderCliCommand,
} from './utils.js';
