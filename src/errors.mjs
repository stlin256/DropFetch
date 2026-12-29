export class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

export function errorBody(error) {
  return {
    error: {
      code: error.code || 'internal',
      message: error.message || '请求失败',
      ...(error.details === undefined ? {} : { details: error.details }),
    },
  };
}
