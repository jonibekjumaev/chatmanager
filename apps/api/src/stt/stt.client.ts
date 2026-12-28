/** Speech-to-text. A narrow interface so the provider can be swapped (and faked in tests). */
export interface SttClient {
  transcribe(input: { audio: Buffer; filename: string; mimeType: string }): Promise<string>;
}
export const STT_CLIENT = Symbol('STT_CLIENT');

/** `permanent` = retrying will not help (bad audio, bad key); anything else is retried. */
export class SttError extends Error {
  constructor(
    message: string,
    readonly permanent: boolean,
  ) {
    super(message);
  }
}
