export type { CreateUgInteropResult } from './create-ug-interop.ts';
export { createUgInterop } from './create-ug-interop.ts';
export type { DecodePositionResult } from './decode-position.ts';
export {
  decodePlaybackPositionEvent,
  describePositionEventArityMismatch,
  EXPECTED_POSITION_EVENT_ARITY,
} from './decode-position.ts';
export type { FindXtzApiResult } from './find-xtz-api.ts';
export {
  findPreactRoots,
  findXtzApi,
  findXtzApiFromHost,
} from './find-xtz-api.ts';
export type { Logger } from './logger.ts';
export { consoleLogger } from './logger.ts';
export type { PositionDiscontinuity, RewindWatcher } from './poll.ts';
export {
  createRewindWatcher,
  detectRewind,
  POLL_INTERVAL_MS,
  REWIND_THRESHOLD_SECONDS,
} from './poll.ts';
export type {
  PollScheduler,
  PositionPollLoop,
  PositionPollLoopOptions,
} from './poll-loop.ts';
export { createPositionPollLoop } from './poll-loop.ts';
export type { DecodeTransportResult } from './transport.ts';
export { decodeTransportSignal } from './transport.ts';
export type {
  PlaybackPositionSample,
  PlaybackPositionUpdate,
  PlaybackTransportState,
  UgInterop,
  UgInteropFailure,
  Unsubscribe,
} from './types.ts';
export type {
  GetWasmModuleResult,
  ValidateWasmCallbacksResult,
  WasmModule,
  XtzCallbackName,
} from './xtz-hooks.ts';
export {
  describeCallbackIssue,
  getWasmModule,
  hookWasmCallback,
  validateWasmCallbacks,
} from './xtz-hooks.ts';
