"use strict";

// An error caused by invalid client input; its message is safe to show users.
class RequestError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status || 400;
  }
}

function sendError(request, response, error, logMessage, publicMessage, status) {
  if (error instanceof RequestError) {
    const body = { error: error.message };
    if (error.code) body.code = error.code;
    if (error.details) body.details = error.details;
    return response.status(error.status).json(body);
  }
  const log = request.log || console;
  if (log.error === console.error) console.error(logMessage + ":", error && error.message);
  else log.error({ err: error }, logMessage);
  return response.status(error.status || status || 500).json({ error: error.publicMessage || publicMessage });
}

// Wraps an async route handler: RequestErrors become 4xx JSON responses, any
// other error is logged and answered with a generic message.
function asyncRoute(handler, logMessage, publicMessage, status) {
  return async function (request, response, next) {
    try {
      await handler(request, response, next);
    } catch (error) {
      if (response.headersSent) return next(error);
      sendError(request, response, error, logMessage, publicMessage || "Something went wrong. Please try again.", status);
    }
  };
}

module.exports = { RequestError, sendError, asyncRoute };
