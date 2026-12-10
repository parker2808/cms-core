import type { StudioApiErrorCode } from './api-response.ts';

export type StudioActionSuccess<T> = { ok: true; data: T };

export type StudioActionFailure = {
  ok: false;
  error: { code: StudioApiErrorCode; requestId: string };
};

export type StudioActionResult<T> = StudioActionSuccess<T> | StudioActionFailure;

export function actionSuccess<T>(data: T): StudioActionSuccess<T> {
  return { ok: true, data };
}

export function actionFailure(
  code: StudioApiErrorCode,
  requestId: string,
): StudioActionFailure {
  return { ok: false, error: { code, requestId } };
}